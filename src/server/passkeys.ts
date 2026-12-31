import crypto from 'node:crypto';
import type { DB } from './db.js';

/**
 * Minimal WebAuthn server verification for Inumio's optional passkey sign-in.
 *
 * The implementation deliberately depends only on node:crypto: a passkey is verified by
 * checking the browser's client data, the authenticator data, and the signature made by
 * the credential's public key. Attestation statements are not evaluated because Inumio
 * asks authenticators for `attestation: "none"` and does not make trust decisions about
 * device models; registration itself is gated by a signed-in session and the account
 * password. Supported algorithms are the three the browser prompt offers: ES256, RS256
 * and EdDSA (Ed25519).
 */

export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_PASSKEYS_PER_USER = 10;
export const SUPPORTED_ALGORITHMS = [-7, -257, -8] as const;
export const PASSKEY_TRANSPORTS = ['usb', 'nfc', 'ble', 'hybrid', 'internal'] as const;

export interface PasskeyRow {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: string;
  algorithm: number;
  sign_count: number;
  name: string;
  transports: string;
  aaguid: string | null;
  user_handle: string;
  created_at: string;
  last_used_at: string | null;
}

export interface PasskeyChallengeRow {
  id: string;
  challenge: string;
  type: 'registration' | 'authentication';
  user_id: string | null;
  username_lower: string | null;
  conditional: number;
  created_at: string;
  expires_at: string;
}

export interface PasskeyCredentialRow extends PasskeyRow {
  username: string;
  username_lower: string;
}

export interface RegistrationPasskeyRow {
  registration_id: string;
  credential_id: string;
  public_key: string;
  algorithm: number;
  sign_count: number;
  name: string;
  transports: string;
  aaguid: string | null;
  user_handle: string;
  created_at: string;
}

export class PasskeyVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasskeyVerificationError';
  }
}

export class PasskeyConflictError extends Error {
  constructor() {
    super('this passkey is already registered');
    this.name = 'PasskeyConflictError';
  }
}

export class PasskeyLimitError extends Error {
  constructor() {
    super(`an account can have at most ${MAX_PASSKEYS_PER_USER} passkeys`);
    this.name = 'PasskeyLimitError';
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function fail(message: string): never {
  throw new PasskeyVerificationError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Decode an unpadded base64url string. Anything else is a malformed credential. */
export function fromBase64url(value: string, maxBytes = 1024 * 1024): Buffer {
  if (typeof value !== 'string' || value.length === 0) fail('empty base64url value');
  const normalized = value.replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(normalized)) fail('invalid base64url value');
  if (Math.floor((normalized.length * 3) / 4) > maxBytes) fail('base64url value is too large');
  return Buffer.from(normalized, 'base64url');
}

export function toBase64url(value: Buffer | Uint8Array): string {
  return Buffer.from(value).toString('base64url');
}

interface CborItem {
  value: unknown;
  offset: number;
}

function readCborLength(
  bytes: Buffer,
  offset: number,
  additional: number,
): { value: number; offset: number } {
  if (additional < 24) return { value: additional, offset };
  if (additional === 24) {
    if (offset + 1 > bytes.length) fail('truncated CBOR');
    return { value: bytes.readUInt8(offset), offset: offset + 1 };
  }
  if (additional === 25) {
    if (offset + 2 > bytes.length) fail('truncated CBOR');
    return { value: bytes.readUInt16BE(offset), offset: offset + 2 };
  }
  if (additional === 26) {
    if (offset + 4 > bytes.length) fail('truncated CBOR');
    return { value: bytes.readUInt32BE(offset), offset: offset + 4 };
  }
  if (additional === 27) {
    if (offset + 8 > bytes.length) fail('truncated CBOR');
    const value = bytes.readBigUInt64BE(offset);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail('CBOR integer is too large');
    return { value: Number(value), offset: offset + 8 };
  }
  fail('unsupported CBOR length');
}

/** Decode the small definite-length CBOR subset used by WebAuthn/COSE structures. */
function decodeCborItem(bytes: Buffer, offset: number, depth: number): CborItem {
  if (depth > 16) fail('CBOR nesting is too deep');
  if (offset >= bytes.length) fail('truncated CBOR');
  const initial = bytes.readUInt8(offset);
  const major = initial >> 5;
  const additional = initial & 31;
  if (additional === 31) fail('indefinite-length CBOR is not supported');
  const start = offset + 1;
  if (major === 0) {
    const length = readCborLength(bytes, start, additional);
    return { value: length.value, offset: length.offset };
  }
  if (major === 1) {
    const length = readCborLength(bytes, start, additional);
    return { value: -1 - length.value, offset: length.offset };
  }
  if (major === 2 || major === 3) {
    const length = readCborLength(bytes, start, additional);
    if (length.offset + length.value > bytes.length) fail('truncated CBOR string');
    const raw = bytes.subarray(length.offset, length.offset + length.value);
    return {
      value: major === 2 ? Buffer.from(raw) : raw.toString('utf8'),
      offset: length.offset + length.value,
    };
  }
  if (major === 4) {
    const length = readCborLength(bytes, start, additional);
    if (length.value > 1024) fail('CBOR array is too long');
    const items: unknown[] = [];
    let cursor = length.offset;
    for (let index = 0; index < length.value; index += 1) {
      const item = decodeCborItem(bytes, cursor, depth + 1);
      items.push(item.value);
      cursor = item.offset;
    }
    return { value: items, offset: cursor };
  }
  if (major === 5) {
    const length = readCborLength(bytes, start, additional);
    if (length.value > 1024) fail('CBOR map is too long');
    const map = new Map<unknown, unknown>();
    let cursor = length.offset;
    for (let index = 0; index < length.value; index += 1) {
      const key = decodeCborItem(bytes, cursor, depth + 1);
      const value = decodeCborItem(bytes, key.offset, depth + 1);
      map.set(key.value, value.value);
      cursor = value.offset;
    }
    return { value: map, offset: cursor };
  }
  if (major === 6) {
    const tag = readCborLength(bytes, start, additional);
    return decodeCborItem(bytes, tag.offset, depth + 1);
  }
  if (major === 7) {
    if (additional === 20) return { value: false, offset: start };
    if (additional === 21) return { value: true, offset: start };
    if (additional === 22) return { value: null, offset: start };
    if (additional === 23) return { value: undefined, offset: start };
    fail('unsupported CBOR simple value');
  }
  return fail('unsupported CBOR value');
}

interface CoseKey {
  algorithm: number;
  jwk: crypto.JsonWebKey;
}

function coseNumber(map: Map<unknown, unknown>, key: number, label: string): number {
  const value = map.get(key);
  if (typeof value !== 'number' || !Number.isInteger(value)) fail(`missing COSE ${label}`);
  return value;
}

function coseBytes(map: Map<unknown, unknown>, key: number, label: string): Buffer {
  const value = map.get(key);
  if (!Buffer.isBuffer(value) || value.length === 0) fail(`missing COSE ${label}`);
  return value;
}

function parseCosePublicKey(raw: Buffer): CoseKey {
  const decoded = decodeCborItem(raw, 0, 0);
  if (decoded.offset !== raw.length || !(decoded.value instanceof Map)) {
    fail('invalid COSE public key');
  }
  const map = decoded.value as Map<unknown, unknown>;
  const kty = coseNumber(map, 1, 'key type');
  const algorithm = coseNumber(map, 3, 'algorithm');
  if (!(SUPPORTED_ALGORITHMS as readonly number[]).includes(algorithm)) {
    fail('unsupported passkey algorithm');
  }
  let jwk: crypto.JsonWebKey;
  if (kty === 2) {
    if (algorithm !== -7) fail('key type does not match algorithm');
    if (coseNumber(map, -1, 'curve') !== 1) fail('unsupported EC curve');
    const x = coseBytes(map, -2, 'x coordinate');
    const y = coseBytes(map, -3, 'y coordinate');
    if (x.length !== 32 || y.length !== 32) fail('invalid P-256 coordinate');
    jwk = { kty: 'EC', crv: 'P-256', x: toBase64url(x), y: toBase64url(y) };
  } else if (kty === 3) {
    if (algorithm !== -257) fail('key type does not match algorithm');
    const n = coseBytes(map, -1, 'modulus');
    const e = coseBytes(map, -2, 'exponent');
    if (n.length > 512 || e.length > 8) fail('invalid RSA key');
    jwk = { kty: 'RSA', n: toBase64url(n), e: toBase64url(e) };
  } else if (kty === 1) {
    if (algorithm !== -8) fail('key type does not match algorithm');
    if (coseNumber(map, -1, 'curve') !== 6) fail('unsupported OKP curve');
    const x = coseBytes(map, -2, 'public key');
    if (x.length !== 32) fail('invalid Ed25519 public key');
    jwk = { kty: 'OKP', crv: 'Ed25519', x: toBase64url(x) };
  } else {
    fail('unsupported COSE key type');
  }
  try {
    // Reject malformed coordinates or moduli at registration rather than at login.
    crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    fail('invalid public key');
  }
  return { algorithm, jwk };
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  bytes: Buffer;
}

function parseClientData(encoded: unknown): ClientData {
  if (typeof encoded !== 'string') fail('missing client data');
  const bytes = fromBase64url(encoded, 64 * 1024);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('invalid client data');
  }
  if (!isRecord(parsed)) fail('invalid client data');
  if (
    typeof parsed.type !== 'string' ||
    typeof parsed.challenge !== 'string' ||
    typeof parsed.origin !== 'string'
  ) {
    fail('incomplete client data');
  }
  if (parsed.crossOrigin === true) fail('cross-origin credentials are not accepted');
  return {
    type: parsed.type,
    challenge: parsed.challenge,
    origin: parsed.origin,
    bytes,
  };
}

function sameString(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sameBytes(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function checkClientData(
  clientData: ClientData,
  expected: { type: string; challenge: string; origin: string },
): void {
  if (clientData.type !== expected.type) fail('unexpected credential type');
  if (!sameString(clientData.challenge, expected.challenge)) fail('challenge mismatch');
  if (!sameString(clientData.origin, expected.origin)) fail('origin mismatch');
}

interface AuthenticatorData {
  rpIdHash: Buffer;
  flags: number;
  signCount: number;
  credentialId?: Buffer;
  credentialPublicKey?: Buffer;
  aaguid?: string;
}

function parseAuthenticatorData(bytes: Buffer): AuthenticatorData {
  if (bytes.length < 37) fail('truncated authenticator data');
  const rpIdHash = Buffer.from(bytes.subarray(0, 32));
  const flags = bytes.readUInt8(32);
  const signCount = bytes.readUInt32BE(33);
  let offset = 37;
  let credentialId: Buffer | undefined;
  let credentialPublicKey: Buffer | undefined;
  let aaguid: string | undefined;
  if ((flags & 0x40) !== 0) {
    if (offset + 18 > bytes.length) fail('truncated attested credential data');
    aaguid = bytes.subarray(offset, offset + 16).toString('hex');
    offset += 16;
    const idLength = bytes.readUInt16BE(offset);
    offset += 2;
    if (idLength === 0 || offset + idLength > bytes.length) fail('invalid credential id');
    credentialId = Buffer.from(bytes.subarray(offset, offset + idLength));
    offset += idLength;
    const key = decodeCborItem(bytes, offset, 0);
    credentialPublicKey = Buffer.from(bytes.subarray(offset, key.offset));
    offset = key.offset;
  }
  return { rpIdHash, flags, signCount, credentialId, credentialPublicKey, aaguid };
}

function verifyAuthenticatorFlags(
  data: AuthenticatorData,
  rpId: string,
  requireAttested: boolean,
  requireUserVerification = true,
): void {
  const expectedRpIdHash = crypto.createHash('sha256').update(rpId).digest();
  if (!sameBytes(data.rpIdHash, expectedRpIdHash)) fail('relying party mismatch');
  if ((data.flags & 0x01) === 0) fail('user presence was not verified');
  if (requireUserVerification && (data.flags & 0x04) === 0) {
    fail('user verification was not performed');
  }
  if (requireAttested && ((data.flags & 0x40) === 0 || !data.credentialId || !data.credentialPublicKey)) {
    fail('registration has no credential data');
  }
}

function verifySignature(
  algorithm: number,
  jwk: crypto.JsonWebKey,
  data: Buffer,
  signature: Buffer,
): boolean {
  let key: crypto.KeyObject;
  try {
    key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    return false;
  }
  try {
    if (algorithm === -7) {
      return crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, signature);
    }
    if (algorithm === -257) {
      return crypto.verify(
        'sha256',
        data,
        { key, padding: crypto.constants.RSA_PKCS1_PADDING },
        signature,
      );
    }
    if (algorithm === -8) {
      return crypto.verify(null, data, key, signature);
    }
  } catch {
    return false;
  }
  return false;
}

function checkCredentialId(
  credential: Record<string, unknown>,
  rawId: Buffer,
  expected?: string,
): void {
  if (typeof credential.id !== 'string') fail('missing credential id');
  if (expected !== undefined && !sameString(credential.id, expected)) {
    fail('credential id mismatch');
  }
  if (credential.rawId !== undefined) {
    if (typeof credential.rawId !== 'string') fail('invalid raw credential id');
    if (!sameBytes(fromBase64url(credential.rawId), rawId)) fail('raw credential id mismatch');
  }
  if (credential.type !== undefined && credential.type !== 'public-key') {
    fail('unsupported credential type');
  }
}

function responseRecord(credential: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(credential.response)) fail('missing credential response');
  return credential.response;
}

function sanitizeTransports(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const list: string[] = [];
  for (const item of value) {
    if (
      typeof item === 'string' &&
      (PASSKEY_TRANSPORTS as readonly string[]).includes(item) &&
      !list.includes(item)
    ) {
      list.push(item);
    }
  }
  return list.slice(0, PASSKEY_TRANSPORTS.length);
}

export interface VerifiedPasskeyRegistration {
  credentialId: string;
  publicKey: crypto.JsonWebKey;
  algorithm: number;
  signCount: number;
  transports: string[];
  aaguid: string | null;
}

export interface PasskeyRegistrationCheck {
  credential: unknown;
  challenge: string;
  origin: string;
  rpId: string;
}

export function verifyPasskeyRegistration(
  input: PasskeyRegistrationCheck,
): VerifiedPasskeyRegistration {
  if (!isRecord(input.credential)) fail('missing credential');
  const response = responseRecord(input.credential);
  const clientData = parseClientData(response.clientDataJSON);
  checkClientData(clientData, {
    type: 'webauthn.create',
    challenge: input.challenge,
    origin: input.origin,
  });
  if (typeof response.attestationObject !== 'string') fail('missing attestation object');
  const decoded = decodeCborItem(
    fromBase64url(response.attestationObject, 64 * 1024),
    0,
    0,
  );
  if (!(decoded.value instanceof Map)) fail('invalid attestation object');
  const attestation = decoded.value as Map<unknown, unknown>;
  const format = attestation.get('fmt');
  if (typeof format !== 'string' || format.length === 0) fail('invalid attestation format');
  const authDataBytes = attestation.get('authData');
  if (!Buffer.isBuffer(authDataBytes)) fail('missing authenticator data');
  const authData = parseAuthenticatorData(authDataBytes);
  verifyAuthenticatorFlags(authData, input.rpId, true);
  if (!authData.credentialId || !authData.credentialPublicKey) fail('missing credential data');
  checkCredentialId(input.credential, authData.credentialId);
  const cose = parseCosePublicKey(authData.credentialPublicKey);
  return {
    credentialId: toBase64url(authData.credentialId),
    publicKey: cose.jwk,
    algorithm: cose.algorithm,
    signCount: authData.signCount,
    transports: sanitizeTransports(response.transports),
    aaguid: authData.aaguid ?? null,
  };
}

export interface StoredPasskeyCheck {
  userHandle: string;
  credentialId: string;
  publicKey: string;
  algorithm: number;
  signCount: number;
}

export interface PasskeyAssertionCheck {
  credential: unknown;
  challenge: string;
  origin: string;
  rpId: string;
  stored: StoredPasskeyCheck;
  requireUserVerification?: boolean;
}

export interface VerifiedPasskeyAssertion {
  signCount: number;
}

export function verifyPasskeyAssertion(input: PasskeyAssertionCheck): VerifiedPasskeyAssertion {
  if (!isRecord(input.credential)) fail('missing credential');
  const response = responseRecord(input.credential);
  const clientData = parseClientData(response.clientDataJSON);
  checkClientData(clientData, {
    type: 'webauthn.get',
    challenge: input.challenge,
    origin: input.origin,
  });
  if (typeof response.authenticatorData !== 'string') fail('missing authenticator data');
  if (typeof response.signature !== 'string') fail('missing signature');
  const authDataBytes = fromBase64url(response.authenticatorData, 64 * 1024);
  const authData = parseAuthenticatorData(authDataBytes);
  verifyAuthenticatorFlags(
    authData,
    input.rpId,
    false,
    input.requireUserVerification !== false,
  );
  const credentialId = fromBase64url(input.stored.credentialId);
  checkCredentialId(input.credential, credentialId, input.stored.credentialId);
  if (response.userHandle !== undefined && response.userHandle !== null) {
    if (typeof response.userHandle !== 'string') fail('invalid user handle');
    // Safari reports a missing user handle as an empty string instead of null.
    if (response.userHandle.length > 0) {
      const handle = fromBase64url(response.userHandle);
      if (!sameBytes(handle, Buffer.from(input.stored.userHandle, 'utf8'))) {
        fail('user handle mismatch');
      }
    }
  }
  let jwk: crypto.JsonWebKey;
  try {
    jwk = JSON.parse(input.stored.publicKey) as crypto.JsonWebKey;
  } catch {
    fail('stored public key is invalid');
  }
  const signed = Buffer.concat([
    authDataBytes,
    crypto.createHash('sha256').update(clientData.bytes).digest(),
  ]);
  if (!verifySignature(input.stored.algorithm, jwk, signed, fromBase64url(response.signature, 16 * 1024))) {
    fail('signature verification failed');
  }
  if (input.stored.signCount > 0 && authData.signCount <= input.stored.signCount) {
    fail('signature counter did not increase');
  }
  return {
    signCount: authData.signCount > input.stored.signCount
      ? authData.signCount
      : input.stored.signCount,
  };
}

export function purgeExpiredPasskeyChallenges(db: DB, now = nowIso()): number {
  return Number(db.prepare('DELETE FROM passkey_challenges WHERE expires_at <= ?').run(now).changes);
}

export function createPasskeyChallenge(
  db: DB,
  input: {
    type: 'registration' | 'authentication';
    userId?: string;
    username?: string;
    conditional?: boolean;
    ttlMs?: number;
    now?: Date;
  },
): { flowId: string; challenge: string; expiresAt: string } {
  const now = input.now ?? new Date();
  purgeExpiredPasskeyChallenges(db, now.toISOString());
  const flowId = crypto.randomBytes(18).toString('base64url');
  const challenge = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? PASSKEY_CHALLENGE_TTL_MS)).toISOString();
  db.prepare(
    `INSERT INTO passkey_challenges
       (id, challenge, type, user_id, username_lower, conditional, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    flowId,
    challenge,
    input.type,
    input.userId ?? null,
    input.username ? input.username.trim().toLowerCase() : null,
    input.conditional ? 1 : 0,
    now.toISOString(),
    expiresAt,
  );
  return { flowId, challenge, expiresAt };
}

/**
 * Remove and return a challenge exactly once. The lookup and delete are synchronous on
 * the single SQLite connection, so two concurrent requests cannot both present it.
 */
export function consumePasskeyChallenge(
  db: DB,
  flowId: string,
  type: 'registration' | 'authentication',
  now = nowIso(),
): PasskeyChallengeRow | undefined {
  const row = db
    .prepare(
      `SELECT id, challenge, type, user_id, username_lower, conditional, created_at, expires_at
         FROM passkey_challenges
        WHERE id = ? AND type = ? AND expires_at > ?`,
    )
    .get(flowId, type, now) as PasskeyChallengeRow | undefined;
  if (!row) return undefined;
  const removed = db.prepare('DELETE FROM passkey_challenges WHERE id = ?').run(flowId);
  return Number(removed.changes) > 0 ? row : undefined;
}

export function listUserPasskeys(db: DB, userId: string): PasskeyRow[] {
  return db
    .prepare(
      `SELECT id, user_id, credential_id, public_key, algorithm, sign_count, name,
              transports, aaguid, user_handle, created_at, last_used_at
         FROM user_passkeys
        WHERE user_id = ?
        ORDER BY COALESCE(last_used_at, created_at) DESC, created_at DESC`,
    )
    .all(userId) as unknown as PasskeyRow[];
}

export function countUserPasskeys(db: DB, userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM user_passkeys WHERE user_id = ?')
    .get(userId) as { n: number };
  return Number(row.n);
}

export function findPasskeyForLogin(
  db: DB,
  credentialId: string,
): PasskeyCredentialRow | undefined {
  return db
    .prepare(
      `SELECT p.id, p.user_id, p.credential_id, p.public_key, p.algorithm, p.sign_count,
              p.name, p.transports, p.aaguid, p.user_handle, p.created_at, p.last_used_at,
              u.username, u.username_lower
         FROM user_passkeys p
         JOIN users u ON u.id = p.user_id
        WHERE p.credential_id = ? AND u.deleted_at IS NULL`,
    )
    .get(credentialId) as PasskeyCredentialRow | undefined;
}

function credentialIdExists(db: DB, credentialId: string): boolean {
  const userRow = db
    .prepare('SELECT 1 AS present FROM user_passkeys WHERE credential_id = ?')
    .get(credentialId);
  if (userRow) return true;
  const pendingRow = db
    .prepare('SELECT 1 AS present FROM registration_passkeys WHERE credential_id = ?')
    .get(credentialId);
  return Boolean(pendingRow);
}

export function createUserPasskey(
  db: DB,
  input: {
    userId: string;
    /** The WebAuthn user handle fixed when the credential was created. */
    userHandle?: string;
    credentialId: string;
    publicKey: crypto.JsonWebKey;
    algorithm: number;
    signCount: number;
    name: string;
    transports: string[];
    aaguid: string | null;
    now?: string;
  },
): PasskeyRow {
  if (countUserPasskeys(db, input.userId) >= MAX_PASSKEYS_PER_USER) throw new PasskeyLimitError();
  if (credentialIdExists(db, input.credentialId)) throw new PasskeyConflictError();
  const id = crypto.randomUUID();
  const createdAt = input.now ?? nowIso();
  const userHandle = input.userHandle ?? input.userId;
  db.prepare(
    `INSERT INTO user_passkeys
       (id, user_id, credential_id, public_key, algorithm, sign_count, name, transports,
        aaguid, user_handle, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    id,
    input.userId,
    input.credentialId,
    JSON.stringify(input.publicKey),
    input.algorithm,
    input.signCount,
    input.name,
    JSON.stringify(input.transports),
    input.aaguid,
    userHandle,
    createdAt,
  );
  return {
    id,
    user_id: input.userId,
    credential_id: input.credentialId,
    public_key: JSON.stringify(input.publicKey),
    algorithm: input.algorithm,
    sign_count: input.signCount,
    name: input.name,
    transports: JSON.stringify(input.transports),
    aaguid: input.aaguid,
    user_handle: userHandle,
    created_at: createdAt,
    last_used_at: null,
  };
}

export function createRegistrationPasskey(
  db: DB,
  input: {
    registrationId: string;
    credentialId: string;
    publicKey: crypto.JsonWebKey;
    algorithm: number;
    signCount: number;
    name: string;
    transports: string[];
    aaguid: string | null;
    userHandle: string;
    now?: string;
  },
): void {
  if (credentialIdExists(db, input.credentialId)) throw new PasskeyConflictError();
  db.prepare(
    `INSERT INTO registration_passkeys
       (registration_id, credential_id, public_key, algorithm, sign_count, name, transports,
        aaguid, user_handle, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.registrationId,
    input.credentialId,
    JSON.stringify(input.publicKey),
    input.algorithm,
    input.signCount,
    input.name,
    JSON.stringify(input.transports),
    input.aaguid,
    input.userHandle,
    input.now ?? nowIso(),
  );
}

/**
 * Move a pending registration's passkey into the approved account in the same
 * transaction as the account creation. A credential id claimed by another account in
 * the meantime is dropped rather than blocking the approval.
 */
export function transferRegistrationPasskey(
  db: DB,
  registrationId: string,
  userId: string,
): boolean {
  const row = db
    .prepare(
      `SELECT registration_id, credential_id, public_key, algorithm, sign_count, name,
              transports, aaguid, user_handle, created_at
         FROM registration_passkeys WHERE registration_id = ?`,
    )
    .get(registrationId) as RegistrationPasskeyRow | undefined;
  if (!row) return false;
  const claimed = db
    .prepare('SELECT 1 AS present FROM user_passkeys WHERE credential_id = ?')
    .get(row.credential_id);
  if (claimed) {
    db.prepare('DELETE FROM registration_passkeys WHERE registration_id = ?').run(registrationId);
    return false;
  }
  db.prepare(
    `INSERT INTO user_passkeys
       (id, user_id, credential_id, public_key, algorithm, sign_count, name, transports,
        aaguid, user_handle, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    crypto.randomUUID(),
    userId,
    row.credential_id,
    row.public_key,
    row.algorithm,
    row.sign_count,
    row.name,
    row.transports,
    row.aaguid,
    row.user_handle,
    row.created_at,
  );
  db.prepare('DELETE FROM registration_passkeys WHERE registration_id = ?').run(registrationId);
  return true;
}

export function deleteRegistrationPasskey(db: DB, registrationId: string): number {
  return Number(
    db
      .prepare('DELETE FROM registration_passkeys WHERE registration_id = ?')
      .run(registrationId).changes,
  );
}

export function updatePasskeyUsage(
  db: DB,
  id: string,
  signCount: number,
  at = nowIso(),
): void {
  db.prepare(
    'UPDATE user_passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?',
  ).run(signCount, at, id);
}

export function deleteUserPasskey(db: DB, userId: string, id: string): boolean {
  const result = db
    .prepare('DELETE FROM user_passkeys WHERE id = ? AND user_id = ?')
    .run(id, userId);
  return Number(result.changes) > 0;
}

export function deletePasskeysForUser(db: DB, userId: string): number {
  const result = db.prepare('DELETE FROM user_passkeys WHERE user_id = ?').run(userId);
  return Number(result.changes);
}

export function deletePasskeyChallengesForUser(db: DB, userId: string): number {
  const result = db.prepare('DELETE FROM passkey_challenges WHERE user_id = ?').run(userId);
  return Number(result.changes);
}
