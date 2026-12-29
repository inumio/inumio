import crypto from 'node:crypto';
import type { DB } from './db.js';
import type { PublicUser, Room } from '../shared/types.js';
import {
  SETUP_TOKEN_TTL_MS,
  type SetupCompletionInput,
} from '../shared/setup.js';
import { addRoomMemberIfMissing, createRoom, createUser, findRoomByName, findUserForLogin } from './store.js';
import { saveChatMediaSettings } from './chat-media.js';
import { saveDetailedReadReceipts } from './read-receipts.js';
import { saveAppTimezone } from './app-timezone.js';
import { createUserPasskey, PasskeyConflictError } from './passkeys.js';

export type InstanceSetupState = 'unmanaged' | 'pending' | 'complete';

export interface InstanceSetupRecord {
  state: 'pending' | 'complete';
  tokenHash: string | null;
  tokenExpiresAt: string | null;
  createdAt: string;
  completedAt: string | null;
  completedBy: string | null;
}

/** Raised for setup refusals that the HTTP layer maps to a typed response. */
export class SetupError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string> | undefined;

  constructor(
    status: number,
    message: string,
    code: string,
    fields: Record<string, string> | undefined = undefined,
  ) {
    super(message);
    this.name = 'SetupError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function setupRecord(db: DB): InstanceSetupRecord | undefined {
  const row = db
    .prepare(
      `SELECT state, token_hash, token_expires_at, created_at, completed_at, completed_by
         FROM instance_setup WHERE id = 1`,
    )
    .get() as
    | {
        state: 'pending' | 'complete';
        token_hash: string | null;
        token_expires_at: string | null;
        created_at: string;
        completed_at: string | null;
        completed_by: string | null;
      }
    | undefined;
  if (!row) return undefined;
  return {
    state: row.state,
    tokenHash: row.token_hash,
    tokenExpiresAt: row.token_expires_at,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    completedBy: row.completed_by,
  };
}

export function instanceSetupState(db: DB): InstanceSetupState {
  return setupRecord(db)?.state ?? 'unmanaged';
}

export function setupRequired(db: DB): boolean {
  return instanceSetupState(db) === 'pending';
}

function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function newSetupToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function tokenExpiresAt(now: string, ttlMs: number): string {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new SetupError(500, 'the setup link lifetime is invalid', 'setup_config_invalid');
  }
  return new Date(Date.parse(now) + ttlMs).toISOString();
}

/**
 * Turn an empty database into an intentionally armed setup instance. The installer calls
 * this after the service is provisioned; ordinary starts and tests never do.
 */
export function armInstanceSetup(
  db: DB,
  options: { now?: string; ttlMs?: number } = {},
): { token: string; expiresAt: string } {
  const now = options.now ?? new Date().toISOString();
  const exists = db.prepare('SELECT 1 AS present FROM instance_setup WHERE id = 1').get();
  if (exists) {
    throw new SetupError(409, 'this database has already been set up or armed', 'setup_not_fresh');
  }
  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM users) AS users,
         (SELECT COUNT(*) FROM rooms) AS rooms,
         (SELECT COUNT(*) FROM messages) AS messages,
         (SELECT COUNT(*) FROM sessions) AS sessions,
         (SELECT COUNT(*) FROM app_settings) AS settings`,
    )
    .get() as Record<string, number | bigint>;
  if (
    Number(counts.users) > 0 ||
    Number(counts.rooms) > 0 ||
    Number(counts.messages) > 0 ||
    Number(counts.sessions) > 0 ||
    Number(counts.settings) > 0
  ) {
    throw new SetupError(409, 'this database is not empty; setup will not be armed', 'setup_not_fresh');
  }
  const token = newSetupToken();
  const expiresAt = tokenExpiresAt(now, options.ttlMs ?? SETUP_TOKEN_TTL_MS);
  db.prepare(
    `INSERT INTO instance_setup (id, state, token_hash, token_expires_at, created_at)
     VALUES (1, 'pending', ?, ?, ?)`,
  ).run(tokenHash(token), expiresAt, now);
  return { token, expiresAt };
}

/** Replace the pending bootstrap credential. The previous link stops working immediately. */
export function rotateSetupLink(
  db: DB,
  options: { now?: string; ttlMs?: number } = {},
): { token: string; expiresAt: string } {
  const now = options.now ?? new Date().toISOString();
  const current = setupRecord(db);
  if (!current || current.state !== 'pending') {
    throw new SetupError(
      409,
      current?.state === 'complete'
        ? 'setup is already complete'
        : 'this database is not setup-managed',
      'setup_not_pending',
    );
  }
  const token = newSetupToken();
  const expiresAt = tokenExpiresAt(now, options.ttlMs ?? SETUP_TOKEN_TTL_MS);
  const changed = db
    .prepare(
      `UPDATE instance_setup
          SET token_hash = ?, token_expires_at = ?
        WHERE id = 1 AND state = 'pending'`,
    )
    .run(tokenHash(token), expiresAt);
  if (Number(changed.changes) !== 1) {
    throw new SetupError(409, 'setup is no longer pending', 'setup_not_pending');
  }
  return { token, expiresAt };
}

function sameHash(expected: string, supplied: string): boolean {
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(supplied, 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/**
 * Check a raw credential without exposing which of state, hash or expiry failed. Every
 * refusal is deliberately the same generic error to the caller.
 */
export function verifySetupCredential(
  db: DB,
  token: string,
  now = new Date().toISOString(),
): InstanceSetupRecord {
  const current = setupRecord(db);
  if (
    !current ||
    current.state !== 'pending' ||
    !current.tokenHash ||
    !current.tokenExpiresAt ||
    current.tokenExpiresAt <= now ||
    !sameHash(current.tokenHash, tokenHash(token))
  ) {
    throw new SetupError(
      401,
      'This setup link is not valid or has expired.',
      'setup_link_invalid',
    );
  }
  return current;
}

export interface CompleteSetupInput {
  value: SetupCompletionInput;
  passwordHash: string;
  passkey?: {
    credentialId: string;
    publicKey: crypto.JsonWebKey;
    algorithm: number;
    signCount: number;
    name: string;
    transports: string[];
    aaguid: string | null;
    userHandle: string;
  };
  now?: string;
}

export interface CompleteSetupResult {
  admin: PublicUser;
  room: Room;
}

function assertCompletionCredential(db: DB, token: string, now: string): InstanceSetupRecord {
  return verifySetupCredential(db, token, now);
}

/**
 * Create the founder account, starter channel, settings and completion record atomically.
 * The caller has already validated the payload and hashed the password; every write,
 * including the final single-use claim, is rolled back together on any failure.
 */
export function completeSetup(
  db: DB,
  token: string,
  input: CompleteSetupInput,
): CompleteSetupResult {
  const now = input.now ?? new Date().toISOString();
  const value = input.value;
  db.exec('BEGIN IMMEDIATE');
  try {
    const state = setupRecord(db);
    if (state?.state === 'complete') {
      throw new SetupError(409, 'setup is already complete', 'setup_complete');
    }
    const current = assertCompletionCredential(db, token, now);
    if (findUserForLogin(db, value.admin.username)) {
      throw new SetupError(400, 'that username is already in use', 'setup_invalid', {
        'admin.username': 'That username is already in use.',
      });
    }
    if (findRoomByName(db, value.channel.name)) {
      throw new SetupError(400, 'that channel name is already in use', 'setup_invalid', {
        'channel.title': 'That channel name is already in use.',
      });
    }

    const admin = createUser(db, {
      username: value.admin.username,
      displayName: value.admin.displayName,
      passwordHash: input.passwordHash,
      role: 'admin',
      mustChangePassword: false,
      createdAt: now,
    });
    if (input.passkey) {
      try {
        createUserPasskey(db, {
          userId: admin.id,
          ...input.passkey,
        });
      } catch (error) {
        if (error instanceof PasskeyConflictError) {
          throw new SetupError(
            400,
            'That passkey is already registered.',
            'setup_invalid',
            { passkey: 'That passkey is already registered.' },
          );
        }
        throw error;
      }
    }
    const room = createRoom(db, {
      name: value.channel.name,
      displayName: value.channel.title,
      topic: value.channel.topic,
      isPrivate: value.channel.isPrivate,
      createdBy: admin.id,
      createdAt: now,
    });
    addRoomMemberIfMissing(db, { roomId: room.id, userId: admin.id, joinedAt: now });

    const media = saveChatMediaSettings(
      db,
      {
        allowImages: value.options.fileSharing,
        allowVideo: value.options.fileSharing,
        allowText: value.options.fileSharing,
      },
      admin.id,
      now,
    );
    if (media.errors.length > 0) {
      throw new SetupError(500, 'the starting options could not be saved', 'setup_failed');
    }
    saveDetailedReadReceipts(db, value.options.detailedReadReceipts, admin.id, now);
    const timezone = saveAppTimezone(db, value.options.timezone, admin.id, now);
    if (timezone.errors.length > 0) {
      throw new SetupError(500, 'the starting options could not be saved', 'setup_failed');
    }

    const claimed = db
      .prepare(
        `UPDATE instance_setup
            SET state = 'complete',
                token_hash = NULL,
                token_expires_at = NULL,
                completed_at = ?,
                completed_by = ?
          WHERE id = 1 AND state = 'pending' AND token_hash = ?`,
      )
      .run(now, admin.id, current.tokenHash ?? '');
    if (Number(claimed.changes) !== 1) {
      throw new SetupError(409, 'setup was completed by another request', 'setup_complete');
    }
    db.exec('COMMIT');
    return { admin, room };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // A failed ROLLBACK must not hide the setup error.
    }
    throw error;
  }
}
