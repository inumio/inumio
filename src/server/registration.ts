import crypto from 'node:crypto';
import type { DB } from './db.js';
import { createUser, normalizeUsername, type NewUser } from './store.js';
import {
  createRegistrationPasskey,
  deleteRegistrationPasskey,
  PasskeyConflictError,
  transferRegistrationPasskey,
} from './passkeys.js';
import type { PublicUser } from '../shared/types.js';
import type {
  DeclinedRegistration,
  PendingRegistration,
  RegistrationAdminState,
} from '../shared/registration.js';
import { RECOVERY_CODE_COUNT } from './recovery-code.js';
import { AI_BOT_RESERVED_USERNAME_MESSAGE, isReservedAiBotUsername } from '../shared/ai.js';

const SETTING_KEY = 'public_registrations';

export interface RegistrationLimits {
  maxPending: number;
  maxPerHour: number;
}

export class RegistrationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, message: string, code: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'RegistrationError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface RegistrationRow {
  id: string;
  username: string;
  username_lower: string;
  display_name: string;
  email: string | null;
  password_hash: string | null;
  status: 'pending' | 'approved' | 'declined';
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  user_id: string | null;
}

export function registrationsEnabled(db: DB): boolean {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(SETTING_KEY) as
    | { value: string }
    | undefined;
  return row?.value === '1';
}

export function saveRegistrationsEnabled(
  db: DB,
  enabled: boolean,
  adminId: string,
  at = new Date().toISOString(),
): boolean {
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
                                    updated_by = excluded.updated_by`,
  ).run(SETTING_KEY, enabled ? '1' : '0', at, adminId);
  return enabled;
}

/**
 * Names held by a live account or by a registration that still reserves its username.
 * Approved registrations only follow their account, and a deleted account's tombstone
 * keeps its name for history without blocking a new owner.
 */
export function usernameUnavailable(db: DB, username: string): boolean {
  const normalized = normalizeUsername(username);
  const row = db
    .prepare(
      `SELECT 1 AS present
        WHERE EXISTS (SELECT 1 FROM users WHERE username_lower = ? AND deleted_at IS NULL)
           OR EXISTS (
                SELECT 1 FROM registrations
                 WHERE username_lower = ? AND status IN ('pending', 'declined')
              )`,
    )
    .get(normalized, normalized);
  return Boolean(row);
}

export function pendingRegistrationCount(db: DB): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM registrations WHERE status = 'pending'")
    .get() as { n: number };
  return Number(row.n);
}

function registrationWindow(db: DB, now: string): { pending: number; recent: number; oldest: string | null } {
  const cutoff = new Date(Date.parse(now) - 60 * 60 * 1000).toISOString();
  const row = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS recent,
         MIN(CASE WHEN created_at >= ? THEN created_at END) AS oldest
       FROM registrations`,
    )
    .get(cutoff, cutoff) as
    | { pending: number | null; recent: number | null; oldest: string | null }
    | undefined;
  return {
    pending: Number(row?.pending ?? 0),
    recent: Number(row?.recent ?? 0),
    oldest: row?.oldest ?? null,
  };
}

/** Boundary checks that do not hash a password. The write transaction repeats them. */
export function assertRegistrationCapacity(
  db: DB,
  limits: RegistrationLimits,
  now = new Date().toISOString(),
): void {
  const counts = registrationWindow(db, now);
  if (counts.pending >= limits.maxPending) {
    throw new RegistrationError(
      503,
      'Registration is temporarily full. Try again after an administrator reviews the queue.',
      'registration_full',
    );
  }
  if (counts.recent >= limits.maxPerHour) {
    const oldest = counts.oldest ? Date.parse(counts.oldest) : Date.parse(now);
    const retryAfter = Math.max(1, Math.ceil((oldest + 60 * 60 * 1000 - Date.parse(now)) / 1000));
    throw new RegistrationError(
      429,
      'Too many registrations have been submitted. Try again later.',
      'registration_window_full',
      retryAfter,
    );
  }
}

export interface NewRegistration {
  displayName: string;
  username: string;
  email: string | null;
  passwordHash: string;
  recoveryCodeHashes: string[];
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
  limits: RegistrationLimits;
  now?: string;
}

/**
 * Insert a pending request and its recovery hashes. No user row and no session exist
 * afterwards. The caller has already done the expensive password derivation, so this
 * transaction only rechecks cheap invariants and writes.
 */
export function createRegistration(db: DB, input: NewRegistration): { id: string } {
  const now = input.now ?? new Date().toISOString();
  if (input.recoveryCodeHashes.length !== RECOVERY_CODE_COUNT) {
    throw new RegistrationError(500, 'The recovery-code set is incomplete.', 'registration_config');
  }
  const id = crypto.randomUUID();
  const username = input.username.trim();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!registrationsEnabled(db)) {
      throw new RegistrationError(403, 'Public registration is closed.', 'registration_closed');
    }
    if (isReservedAiBotUsername(username)) {
      throw new RegistrationError(400, AI_BOT_RESERVED_USERNAME_MESSAGE, 'username_reserved');
    }
    if (usernameUnavailable(db, username)) {
      throw new RegistrationError(409, 'That username is not available.', 'username_unavailable');
    }
    assertRegistrationCapacity(db, input.limits, now);
    db.prepare(
      `INSERT INTO registrations
         (id, username, username_lower, display_name, email, password_hash, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      id,
      username,
      normalizeUsername(username),
      input.displayName,
      input.email,
      input.passwordHash,
      now,
    );
    const insertCode = db.prepare(
      `INSERT INTO registration_recovery_codes (registration_id, code_hash, created_at)
       VALUES (?, ?, ?)`,
    );
    for (const hash of input.recoveryCodeHashes) insertCode.run(id, hash, now);
    if (input.passkey) {
      createRegistrationPasskey(db, {
        registrationId: id,
        ...input.passkey,
        now,
      });
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (error instanceof PasskeyConflictError) {
      throw new RegistrationError(
        409,
        'That passkey is already registered on another account. Add it again or continue without one.',
        'passkey_conflict',
      );
    }
    throw error;
  }
  return { id };
}

export function findPendingRegistrationForLogin(db: DB, username: string): RegistrationRow | undefined {
  return db
    .prepare("SELECT * FROM registrations WHERE username_lower = ? AND status = 'pending'")
    .get(normalizeUsername(username)) as RegistrationRow | undefined;
}

export function listPendingRegistrations(db: DB): PendingRegistration[] {
  const rows = db
    .prepare(
      `SELECT id, username, display_name, created_at FROM registrations
        WHERE status = 'pending' ORDER BY created_at ASC, id ASC`,
    )
    .all() as Array<{ id: string; username: string; display_name: string; created_at: string }>;
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    createdAt: row.created_at,
  }));
}

export function listDeclinedRegistrations(db: DB): DeclinedRegistration[] {
  const rows = db
    .prepare(
      `SELECT id, username, display_name, decided_at FROM registrations
        WHERE status = 'declined' ORDER BY decided_at DESC, id DESC`,
    )
    .all() as Array<{
    id: string;
    username: string;
    display_name: string;
    decided_at: string | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    decidedAt: row.decided_at,
  }));
}

export function registrationAdminState(db: DB): RegistrationAdminState {
  const pending = listPendingRegistrations(db);
  return {
    enabled: registrationsEnabled(db),
    pending,
    declined: listDeclinedRegistrations(db),
    pendingCount: pending.length,
  };
}

function pendingRow(db: DB, id: string): RegistrationRow {
  const row = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id) as
    | RegistrationRow
    | undefined;
  if (!row) throw new RegistrationError(404, 'That registration does not exist.', 'registration_missing');
  if (row.status !== 'pending') {
    throw new RegistrationError(409, 'That registration has already been decided.', 'registration_decided');
  }
  return row;
}

/**
 * Approve one pending request. The user, the recovery-code transfer and the registration
 * decision commit together; a repeated or racing decision cannot create a second account.
 */
export function approveRegistration(
  db: DB,
  id: string,
  adminId: string,
  at = new Date().toISOString(),
): PublicUser {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = pendingRow(db, id);
    if (isReservedAiBotUsername(row.username)) {
      throw new RegistrationError(
        409,
        AI_BOT_RESERVED_USERNAME_MESSAGE,
        'username_reserved',
      );
    }
    if (!row.password_hash) {
      throw new RegistrationError(500, 'The pending registration has no password.', 'registration_corrupt');
    }
    const claimed = db
      .prepare('SELECT 1 AS present FROM users WHERE username_lower = ? AND deleted_at IS NULL')
      .get(row.username_lower);
    if (claimed) {
      throw new RegistrationError(
        409,
        'That username now belongs to another account. Decline the request or release the username.',
        'username_unavailable',
      );
    }
    const input: NewUser = {
      username: row.username,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      email: row.email,
      role: 'member',
      mustChangePassword: false,
      createdAt: at,
    };
    const user = createUser(db, input);
    transferRegistrationPasskey(db, id, user.id);
    const hashes = db
      .prepare(
        `SELECT code_hash, created_at FROM registration_recovery_codes
          WHERE registration_id = ? ORDER BY code_hash`,
      )
      .all(id) as Array<{ code_hash: string; created_at: string }>;
    const insertCode = db.prepare(
      'INSERT INTO recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)',
    );
    for (const code of hashes) {
      insertCode.run(crypto.randomUUID(), user.id, code.code_hash, code.created_at);
    }
    const changed = db
      .prepare(
        `UPDATE registrations
            SET status = 'approved', decided_at = ?, decided_by = ?, user_id = ?,
                password_hash = NULL, email = NULL
          WHERE id = ? AND status = 'pending'`,
      )
      .run(at, adminId, user.id, id);
    if (Number(changed.changes) !== 1) {
      throw new RegistrationError(409, 'That registration has already been decided.', 'registration_decided');
    }
    db.prepare('DELETE FROM registration_recovery_codes WHERE registration_id = ?').run(id);
    deleteRegistrationPasskey(db, id);
    db.exec('COMMIT');
    return user;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Close a pending request without creating an account. The username stays reserved. */
export function declineRegistration(
  db: DB,
  id: string,
  adminId: string,
  at = new Date().toISOString(),
): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    pendingRow(db, id);
    const changed = db
      .prepare(
        `UPDATE registrations
            SET status = 'declined', decided_at = ?, decided_by = ?,
                password_hash = NULL, email = NULL
          WHERE id = ? AND status = 'pending'`,
      )
      .run(at, adminId, id);
    if (Number(changed.changes) !== 1) {
      throw new RegistrationError(409, 'That registration has already been decided.', 'registration_decided');
    }
    db.prepare('DELETE FROM registration_recovery_codes WHERE registration_id = ?').run(id);
    deleteRegistrationPasskey(db, id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Remove a declined reservation so the username can be submitted again. This never
 * creates an account and is distinct from approval.
 */
export function releaseDeclinedRegistration(db: DB, id: string): { username: string } {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id) as
      | RegistrationRow
      | undefined;
    if (!row) {
      throw new RegistrationError(404, 'That registration does not exist.', 'registration_missing');
    }
    if (row.status !== 'declined') {
      throw new RegistrationError(
        409,
        'Only a declined registration can have its username released.',
        'registration_not_declined',
      );
    }
    deleteRegistrationPasskey(db, id);
    db.prepare("DELETE FROM registrations WHERE id = ? AND status = 'declined'").run(id);
    db.exec('COMMIT');
    return { username: row.username };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
