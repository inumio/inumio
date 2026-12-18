import crypto from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import {
  UPDATE_ENVELOPE_FORMAT,
  type SignedUpdateDocument,
  type UpdateKeyRole,
  type UpdateTrustedKey,
} from '../shared/updater.js';

const SIGNING_DOMAIN = Buffer.from('inumio-update-signature-v1\0', 'utf8');
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const MAX_ENVELOPE_BYTES = 2 * 1024 * 1024;
const MAX_SIGNATURES = 16;
const ED25519_SIGNATURE_BYTES = 64;

export class UpdateVerificationError extends Error {
  readonly code: 'feed_invalid' | 'trust_unavailable';

  constructor(message: string, code: 'feed_invalid' | 'trust_unavailable' = 'feed_invalid') {
    super(message);
    this.name = 'UpdateVerificationError';
    this.code = code;
  }
}

export interface UpdateSigner {
  keyId: string;
  privateKey: KeyObject;
}

/** A stable, readable identifier for a public key. It is not a secret. */
export function keyIdForPublicKey(publicKey: KeyObject | string): string {
  const der =
    typeof publicKey === 'string'
      ? Buffer.from(publicKey, 'base64url')
      : publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
}

export function publicKeySpkiFromPrivateKey(privateKey: KeyObject): string {
  const publicKey = crypto.createPublicKey(privateKey);
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
}

function signingBytes(payloadBytes: Buffer): Buffer {
  return Buffer.concat([SIGNING_DOMAIN, payloadBytes]);
}

function assertBase64Url(value: unknown, label: string, maxLength: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    !BASE64URL.test(value)
  ) {
    throw new UpdateVerificationError(`${label} is not valid base64url`);
  }
  return value;
}

/**
 * Sign an exact UTF-8 payload. The encoded bytes are the bytes verified; there is no
 * JSON canonicalisation step for two implementations to disagree about.
 */
export function signUpdateEnvelope(
  payload: unknown,
  signers: UpdateSigner[],
): SignedUpdateDocument {
  if (signers.length === 0) throw new Error('at least one signing key is required');
  const payloadBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const payloadText = payloadBytes.toString('base64url');
  const data = signingBytes(payloadBytes);
  const signatures = signers.map((signer) => ({
    keyId: signer.keyId,
    algorithm: 'ed25519',
    signature: crypto.sign(null, data, signer.privateKey).toString('base64url'),
  }));
  return { formatVersion: UPDATE_ENVELOPE_FORMAT, payload: payloadText, signatures };
}

function trustedKeyPublicKey(key: UpdateTrustedKey, now: number): KeyObject | undefined {
  if (key.revoked) return undefined;
  if (key.notBefore !== undefined) {
    const time = Date.parse(key.notBefore);
    if (!Number.isFinite(time) || now < time) return undefined;
  }
  if (key.notAfter !== undefined) {
    const time = Date.parse(key.notAfter);
    if (!Number.isFinite(time) || now > time) return undefined;
  }
  let der: Buffer;
  try {
    der = Buffer.from(key.publicKey, 'base64url');
  } catch {
    return undefined;
  }
  let publicKey: KeyObject;
  try {
    publicKey = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    return undefined;
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') return undefined;
  return publicKey;
}

/**
 * Verify one signed document and return its payload. One authorized signature is
 * sufficient; signatures from rotated or retired keys remain harmless during an
 * overlap. Key role, validity dates and revocation are enforced locally, not supplied
 * by the document being verified.
 */
export function verifyUpdateEnvelope<T>(
  envelope: unknown,
  options: {
    kind: string;
    role: UpdateKeyRole;
    trustedKeys: UpdateTrustedKey[];
    now?: Date;
  },
): T {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new UpdateVerificationError('the signed document is not an object');
  }
  const record = envelope as Record<string, unknown>;
  if (record.formatVersion !== UPDATE_ENVELOPE_FORMAT) {
    throw new UpdateVerificationError('the signed document format is not supported');
  }
  const payloadText = assertBase64Url(record.payload, 'payload', MAX_ENVELOPE_BYTES);
  if (!Array.isArray(record.signatures) || record.signatures.length === 0 || record.signatures.length > MAX_SIGNATURES) {
    throw new UpdateVerificationError('the signed document has no valid signature list');
  }
  const payloadBytes = Buffer.from(payloadText, 'base64url');
  if (payloadBytes.length > MAX_ENVELOPE_BYTES) {
    throw new UpdateVerificationError('the signed payload is too large');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes));
  } catch {
    throw new UpdateVerificationError('the signed payload is not valid UTF-8 JSON');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new UpdateVerificationError('the signed payload is not an object');
  }
  if ((payload as Record<string, unknown>).kind !== options.kind) {
    throw new UpdateVerificationError('the signed document is for a different purpose');
  }

  const now = (options.now ?? new Date()).getTime();
  const keys = options.trustedKeys.filter((key) => key.role === options.role);
  if (keys.length === 0) {
    throw new UpdateVerificationError('no trusted key is configured for this document', 'trust_unavailable');
  }
  const data = signingBytes(payloadBytes);
  let verified = false;
  for (const signature of record.signatures) {
    if (!signature || typeof signature !== 'object' || Array.isArray(signature)) continue;
    const candidate = signature as Record<string, unknown>;
    if (candidate.algorithm !== 'ed25519') continue;
    if (typeof candidate.keyId !== 'string' || candidate.keyId.length === 0) continue;
    if (typeof candidate.signature !== 'string') continue;
    if (!BASE64URL.test(candidate.signature)) continue;
    const signatureBytes = Buffer.from(candidate.signature, 'base64url');
    if (signatureBytes.length !== ED25519_SIGNATURE_BYTES) continue;
    const trusted = keys.find((key) => key.keyId === candidate.keyId);
    if (!trusted) continue;
    const publicKey = trustedKeyPublicKey(trusted, now);
    if (!publicKey) continue;
    try {
      if (crypto.verify(null, data, publicKey, signatureBytes)) verified = true;
    } catch {
      // A malformed key belongs in the operator configuration, not in the browser.
    }
  }
  if (!verified) {
    throw new UpdateVerificationError('the signed document has no valid signature from a trusted key');
  }
  return payload as T;
}
