import crypto from 'node:crypto';
import fs from 'node:fs';
import type { KeyObject } from 'node:crypto';
import { keyIdForPublicKey } from '../../src/updater/signing.js';
import type { UpdateTrustedKey } from '../../src/shared/updater.js';

export interface ReleaseSigningKey {
  keyId: string;
  privateKey: KeyObject;
}

/**
 * Read an offline Ed25519 signing key. It must be a regular, owner-only file because a
 * release key can authorize executable updates. The key id is the public-key
 * fingerprint used by trusted-key records, so a mismatched id cannot be used silently.
 */
export function readReleaseSigningKey(file: string): ReleaseSigningKey {
  const stats = fs.lstatSync(file);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error('the release signing key must be a regular file');
  }
  if (stats.size > 64 * 1024) throw new Error('the release signing key file is too large');
  if ((stats.mode & 0o077) !== 0) {
    throw new Error('the release signing key file must not be accessible by group or other');
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (
    parsed.formatVersion !== 1 ||
    parsed.role !== 'release' ||
    typeof parsed.keyId !== 'string' ||
    typeof parsed.privateKey !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(parsed.privateKey)
  ) {
    throw new Error('the release signing key file has an unsupported format');
  }
  let privateKey: KeyObject;
  try {
    privateKey = crypto.createPrivateKey({
      key: Buffer.from(parsed.privateKey, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    });
  } catch {
    throw new Error('the release signing key file does not contain an Ed25519 private key');
  }
  let publicKey: KeyObject;
  try {
    publicKey = crypto.createPublicKey(privateKey);
  } catch {
    throw new Error('the release signing key file does not contain a usable private key');
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('the release signing key must be Ed25519');
  }
  const fingerprint = keyIdForPublicKey(publicKey);
  if (fingerprint !== parsed.keyId) {
    throw new Error('the release signing key id does not match the key');
  }
  if (
    parsed.publicKey !== undefined &&
    (typeof parsed.publicKey !== 'string' ||
      parsed.publicKey !== publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'))
  ) {
    throw new Error('the release signing key file has a mismatched public key');
  }
  return { keyId: parsed.keyId, privateKey };
}

/** The public trust record for an offline release signing key. */
export function releaseTrustKey(key: ReleaseSigningKey): UpdateTrustedKey {
  const publicKey = crypto.createPublicKey(key.privateKey);
  const keyId = keyIdForPublicKey(publicKey);
  if (keyId !== key.keyId) throw new Error('the release signing key id does not match its public key');
  return {
    keyId,
    role: 'release',
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
}

export interface FeedSigningKey {
  keyId: string;
  privateKey: KeyObject;
}

/** Read an offline updater-feed signing key. Like release keys it must be owner-only. */
export function readFeedSigningKey(file: string): FeedSigningKey {
  const stats = fs.lstatSync(file);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error('the feed signing key must be a regular file');
  }
  if (stats.size > 64 * 1024) throw new Error('the feed signing key file is too large');
  if ((stats.mode & 0o077) !== 0) {
    throw new Error('the feed signing key file must not be accessible by group or other');
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (
    parsed.formatVersion !== 1 ||
    parsed.role !== 'feed' ||
    typeof parsed.keyId !== 'string' ||
    typeof parsed.privateKey !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(parsed.privateKey)
  ) {
    throw new Error('the feed signing key file has an unsupported format');
  }
  let privateKey: KeyObject;
  try {
    privateKey = crypto.createPrivateKey({
      key: Buffer.from(parsed.privateKey, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    });
  } catch {
    throw new Error('the feed signing key file does not contain an Ed25519 private key');
  }
  let publicKey: KeyObject;
  try {
    publicKey = crypto.createPublicKey(privateKey);
  } catch {
    throw new Error('the feed signing key file does not contain a usable private key');
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('the feed signing key must be Ed25519');
  }
  const fingerprint = keyIdForPublicKey(publicKey);
  if (fingerprint !== parsed.keyId) {
    throw new Error('the feed signing key id does not match the key');
  }
  if (
    parsed.publicKey !== undefined &&
    (typeof parsed.publicKey !== 'string' ||
      parsed.publicKey !== publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'))
  ) {
    throw new Error('the feed signing key file has a mismatched public key');
  }
  return { keyId: parsed.keyId, privateKey };
}

/** The public trust record for an updater-feed signing key. */
export function feedTrustKey(key: FeedSigningKey): UpdateTrustedKey {
  const publicKey = crypto.createPublicKey(key.privateKey);
  const keyId = keyIdForPublicKey(publicKey);
  if (keyId !== key.keyId) throw new Error('the feed signing key id does not match its public key');
  return {
    keyId,
    role: 'feed',
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
}
