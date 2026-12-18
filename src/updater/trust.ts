import crypto from 'node:crypto';
import fs from 'node:fs';
import type { UpdateKeyRole, UpdateTrustedKey } from '../shared/updater.js';

const MAX_TRUST_BYTES = 256 * 1024;
const MAX_TRUST_KEYS = 32;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export class UpdateTrustError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpdateTrustError';
  }
}

function isRole(value: unknown): value is UpdateKeyRole {
  return value === 'feed' || value === 'release';
}

function parseTrustedKey(raw: unknown, index: number): UpdateTrustedKey {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new UpdateTrustError(`trusted key ${index + 1} is not an object`);
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.keyId !== 'string' || !KEY_ID.test(record.keyId)) {
    throw new UpdateTrustError(`trusted key ${index + 1} has an invalid keyId`);
  }
  if (!isRole(record.role)) {
    throw new UpdateTrustError(`trusted key ${index + 1} has an invalid role`);
  }
  if (
    typeof record.publicKey !== 'string' ||
    record.publicKey.length === 0 ||
    record.publicKey.length > 4096 ||
    !BASE64URL.test(record.publicKey)
  ) {
    throw new UpdateTrustError(`trusted key ${index + 1} has an invalid public key`);
  }
  let publicKey: crypto.KeyObject;
  try {
    publicKey = crypto.createPublicKey({
      key: Buffer.from(record.publicKey, 'base64url'),
      format: 'der',
      type: 'spki',
    });
  } catch {
    throw new UpdateTrustError(`trusted key ${index + 1} has an invalid public key`);
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new UpdateTrustError(`trusted key ${index + 1} is not an Ed25519 key`);
  }
  for (const field of ['notBefore', 'notAfter'] as const) {
    const value = record[field];
    if (value !== undefined && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) {
      throw new UpdateTrustError(`trusted key ${index + 1} has an invalid ${field}`);
    }
  }
  if (record.notBefore !== undefined && record.notAfter !== undefined) {
    if (Date.parse(record.notBefore as string) > Date.parse(record.notAfter as string)) {
      throw new UpdateTrustError(`trusted key ${index + 1} has an empty validity window`);
    }
  }
  if (record.revoked !== undefined && typeof record.revoked !== 'boolean') {
    throw new UpdateTrustError(`trusted key ${index + 1} has an invalid revoked marker`);
  }
  return {
    keyId: record.keyId,
    role: record.role,
    publicKey: record.publicKey,
    ...(record.notBefore === undefined ? {} : { notBefore: record.notBefore as string }),
    ...(record.notAfter === undefined ? {} : { notAfter: record.notAfter as string }),
    ...(record.revoked === undefined ? {} : { revoked: record.revoked }),
  };
}

export function parseUpdateTrust(text: string): UpdateTrustedKey[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new UpdateTrustError('the update trust file is not valid JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new UpdateTrustError('the update trust file is not an object');
  }
  const record = raw as Record<string, unknown>;
  if (record.formatVersion !== 1) {
    throw new UpdateTrustError('the update trust file format is not supported');
  }
  if (!Array.isArray(record.keys) || record.keys.length === 0 || record.keys.length > MAX_TRUST_KEYS) {
    throw new UpdateTrustError('the update trust file has no usable key list');
  }
  const keys = record.keys.map(parseTrustedKey);
  const ids = new Set<string>();
  for (const key of keys) {
    if (ids.has(key.keyId)) throw new UpdateTrustError('the update trust file repeats a keyId');
    ids.add(key.keyId);
  }
  return keys;
}

/**
 * Read the locally installed trust anchors. This file selects which keys are allowed;
 * no key supplied by a feed, package or web request can extend it.
 */
export function readUpdateTrust(file: string): UpdateTrustedKey[] {
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(file);
  } catch {
    throw new UpdateTrustError('the update trust file could not be read');
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new UpdateTrustError('the update trust path must be a regular file');
  }
  if (stats.size > MAX_TRUST_BYTES) {
    throw new UpdateTrustError('the update trust file is too large');
  }
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new UpdateTrustError('the update trust file could not be read');
  }
  return parseUpdateTrust(text);
}
