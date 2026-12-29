import crypto from 'node:crypto';
import type { DB } from './db.js';
import { aiBotId } from './bot-identity.js';
import { MAX_ATTACHMENTS_PER_MESSAGE } from '../shared/uploads.js';
import {
  parseMarkdown,
  type MarkdownBlock,
  type RichToken,
} from '../shared/richtext.js';
import { readByEveryoneAt, recordSenderReceipt, roomReadPoint } from './read-receipts.js';
import type {
  AccountSecurity,
  AdminUser,
  DirectoryChannel,
  Message,
  MessageAttachment,
  MessageAuthor,
  MessageMention,
  MessagePage,
  MessageReceipt,
  PresenceStatus,
  PruneAuthor,
  PublicUser,
  Role,
  Room,
  RoomWithCounts,
  SearchHit,
  UploadInfo,
  UserState,
} from '../shared/types.js';

export interface UserRow {
  id: string;
  username: string;
  username_lower: string;
  display_name: string;
  password_hash: string;
  email: string | null;
  role: Role;
  avatar_color: string;
  avatar_file: string | null;
  avatar_mime: string | null;
  avatar_version: string | null;
  must_change_password: number;
  password_changed_at: string | null;
  created_at: string;
  deleted_at: string | null;
  is_bot: number;
}

interface PublicUserRow {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  avatar_color: string;
  avatar_version: string | null;
}

export interface UserStateRow extends PublicUserRow {
  status_text: string | null;
  manual_status: PresenceStatus;
  last_active_at: string | null;
}

export interface NewUser {
  username: string;
  displayName: string;
  passwordHash: string;
  role?: Role;
  avatarColor?: string;
  createdAt?: string;
  /** Set when an administrator chose the initial password. */
  mustChangePassword?: boolean;
  /** Optional registration email. It is stored only; no application path reads it. */
  email?: string | null;
  /** The workspace assistant account; its handle may be renamed later without losing the row. */
  isBot?: boolean;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export function userAvatarUrl(id: string, version: string | null): string | null {
  return version
    ? `/api/users/${encodeURIComponent(id)}/avatar?v=${encodeURIComponent(version)}`
    : null;
}

export function toPublicUser(row: PublicUserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    avatarColor: row.avatar_color,
    avatarUrl: userAvatarUrl(row.id, row.avatar_version),
  };
}

export function createUser(db: DB, input: NewUser): PublicUser {
  const id = crypto.randomUUID();
  const createdAt = input.createdAt ?? nowIso();
  const username = input.username.trim();
  db.prepare(
    `INSERT INTO users (id, username, username_lower, display_name, password_hash, email, role, avatar_color,
                        must_change_password, password_changed_at, created_at, is_bot)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    username,
    normalizeUsername(username),
    input.displayName,
    input.passwordHash,
    input.email ?? null,
    input.role ?? 'member',
    input.avatarColor ?? '#1D74F5',
    input.mustChangePassword ? 1 : 0,
    createdAt,
    createdAt,
    input.isBot ? 1 : 0,
  );
  return {
    id,
    username,
    displayName: input.displayName,
    role: input.role ?? 'member',
    avatarColor: input.avatarColor ?? '#1D74F5',
    avatarUrl: null,
  };
}

export function findUserForLogin(db: DB, username: string): UserRow | undefined {
  return db
    .prepare('SELECT * FROM users WHERE username_lower = ? AND deleted_at IS NULL')
    .get(normalizeUsername(username)) as UserRow | undefined;
}

export function findUserByUsername(db: DB, username: string): UserRow | undefined {
  return findUserForLogin(db, username);
}

export function findUserById(db: DB, id: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(id) as
    | UserRow
    | undefined;
}

export function getPublicUser(db: DB, id: string): PublicUser | undefined {
  const row = db
    .prepare(
      'SELECT id, username, display_name, role, avatar_color, avatar_version FROM users WHERE id = ? AND deleted_at IS NULL',
    )
    .get(id) as PublicUserRow | undefined;
  return row ? toPublicUser(row) : undefined;
}

export function listUsers(db: DB): PublicUser[] {
  const rows = db
    .prepare(
      'SELECT id, username, display_name, role, avatar_color, avatar_version FROM users WHERE deleted_at IS NULL ORDER BY display_name ASC, username ASC',
    )
    .all() as unknown as PublicUserRow[];
  return rows.map(toPublicUser);
}

export function updateUserRole(db: DB, id: string, role: Role): number {
  return Number(
    db.prepare('UPDATE users SET role = ? WHERE id = ? AND deleted_at IS NULL').run(role, id)
      .changes,
  );
}

export function updateUserUsername(db: DB, id: string, username: string): number {
  return Number(
    db
      .prepare(
        'UPDATE users SET username = ?, username_lower = ? WHERE id = ? AND deleted_at IS NULL',
      )
      .run(username.trim(), normalizeUsername(username), id).changes,
  );
}

export function updateUserDisplayName(db: DB, id: string, displayName: string): number {
  return Number(
    db
      .prepare('UPDATE users SET display_name = ? WHERE id = ? AND deleted_at IS NULL')
      .run(displayName, id).changes,
  );
}

export function updateUserAvatarColor(db: DB, id: string, avatarColor: string): number {
  return Number(
    db
      .prepare('UPDATE users SET avatar_color = ? WHERE id = ? AND deleted_at IS NULL')
      .run(avatarColor, id).changes,
  );
}

export function updateUserStatusText(db: DB, id: string, statusText: string | null): number {
  return Number(
    db
      .prepare('UPDATE users SET status_text = ? WHERE id = ? AND deleted_at IS NULL')
      .run(statusText, id).changes,
  );
}

export function updateUserManualStatus(
  db: DB,
  id: string,
  status: PresenceStatus,
): number {
  return Number(
    db
      .prepare('UPDATE users SET manual_status = ? WHERE id = ? AND deleted_at IS NULL')
      .run(status, id).changes,
  );
}

export function updateUserLastActive(db: DB, id: string, at: string): number {
  return Number(
    db
      .prepare('UPDATE users SET last_active_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(at, id).changes,
  );
}

/**
 * Replace the credential and record whether the person still has to pick their own.
 * `mustChange` is set by an administrator reset and cleared by a self-service change
 * or a recovery-code sign-in.
 */
export function setUserPassword(
  db: DB,
  id: string,
  passwordHash: string,
  mustChange: boolean,
  at = nowIso(),
): number {
  return Number(
    db
      .prepare(
        `UPDATE users
            SET password_hash = ?, must_change_password = ?, password_changed_at = ?
          WHERE id = ?`,
      )
      .run(passwordHash, mustChange ? 1 : 0, at, id).changes,
  );
}

export function mustChangePassword(db: DB, id: string): boolean {
  const row = db
    .prepare('SELECT must_change_password FROM users WHERE id = ? AND deleted_at IS NULL')
    .get(id) as { must_change_password: number } | undefined;
  return Boolean(row?.must_change_password);
}

export interface PasswordChangeInput {
  userId: string;
  passwordHash: string;
  mustChange: boolean;
  /** Keep this session (a self-service change); omit to revoke every session. */
  keepTokenHash?: string;
  /** Administrator resets invalidate the whole code set. */
  clearRecoveryCodes?: boolean;
  /** A reset or recovery also retires every registered passkey. */
  clearPasskeys?: boolean;
  /** A recovery sign-in marks only the presented code used; the rest stay valid. */
  recoveryCodeToUse?: string;
  at?: string;
}

/** The presented recovery code lost a race or was already consumed. */
export class RecoveryCodeConflictError extends Error {
  constructor() {
    super('recovery code is no longer valid');
  }
}

/**
 * The credential write and its session/recovery consequences are one transaction: a
 * password change must never leave the old sessions alive if the delete fails.
 */
export function applyPasswordChange(
  db: DB,
  input: PasswordChangeInput,
): { sessionsRevoked: number; recoveryCodesCleared: number; passkeysRemoved: number } {
  db.exec('BEGIN');
  try {
    setUserPassword(
      db,
      input.userId,
      input.passwordHash,
      input.mustChange,
      input.at ?? nowIso(),
    );
    const sessionsRevoked = input.keepTokenHash
      ? deleteOtherSessionsForUser(db, input.userId, input.keepTokenHash)
      : deleteAllSessionsForUser(db, input.userId);
    let recoveryCodesCleared = 0;
    let passkeysRemoved = 0;
    if (input.clearPasskeys) {
      passkeysRemoved = Number(
        db.prepare('DELETE FROM user_passkeys WHERE user_id = ?').run(input.userId).changes,
      );
      db.prepare('DELETE FROM passkey_challenges WHERE user_id = ?').run(input.userId);
    }
    if (input.recoveryCodeToUse) {
      // The conditional UPDATE is the single-use gate: a second concurrent request sees 0
      // changes, rolls the password write back and gets the generic recovery error.
      if (markRecoveryCodeUsed(db, input.recoveryCodeToUse, input.at ?? nowIso()) === 0) {
        throw new RecoveryCodeConflictError();
      }
    } else if (input.clearRecoveryCodes) {
      recoveryCodesCleared = deleteRecoveryCodesForUser(db, input.userId);
    }
    db.exec('COMMIT');
    return { sessionsRevoked, recoveryCodesCleared, passkeysRemoved };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function accountSecurity(db: DB, id: string): AccountSecurity {
  const row = db
    .prepare(
      `SELECT must_change_password,
              (SELECT COUNT(*) FROM recovery_codes
                WHERE user_id = users.id AND used_at IS NULL) AS recovery_codes_remaining
         FROM users WHERE id = ?`,
    )
    .get(id) as
    | { must_change_password: number; recovery_codes_remaining: number }
    | undefined;
  return {
    mustChangePassword: Boolean(row?.must_change_password),
    recoveryCodesRemaining: row?.recovery_codes_remaining ?? 0,
  };
}

export interface RecoveryCodeRow {
  id: string;
  user_id: string;
  code_hash: string;
  created_at: string;
  used_at: string | null;
}

/**
 * Replace the account's whole recovery set. The caller keeps the plaintext and gives it
 * to the user once; only hashes go into the database.
 */
export function replaceRecoveryCodes(
  db: DB,
  userId: string,
  codeHashes: string[],
  at = nowIso(),
): number {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
    const insert = db.prepare(
      'INSERT INTO recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)',
    );
    for (const hash of codeHashes) insert.run(crypto.randomUUID(), userId, hash, at);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return codeHashes.length;
}

export function findUnusedRecoveryCode(db: DB, codeHash: string): RecoveryCodeRow | undefined {
  return db
    .prepare('SELECT * FROM recovery_codes WHERE code_hash = ? AND used_at IS NULL')
    .get(codeHash) as RecoveryCodeRow | undefined;
}

export function markRecoveryCodeUsed(db: DB, id: string, at = nowIso()): number {
  return Number(
    db.prepare('UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL').run(at, id)
      .changes,
  );
}

export function deleteRecoveryCodesForUser(db: DB, userId: string): number {
  return Number(db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId).changes);
}

export function listAdminUsers(db: DB): AdminUser[] {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.avatar_color, u.avatar_version,
              u.must_change_password,
              (SELECT COUNT(*) FROM recovery_codes rc
                WHERE rc.user_id = u.id AND rc.used_at IS NULL) AS recovery_codes_remaining
         FROM users u
        WHERE u.deleted_at IS NULL
        ORDER BY u.display_name ASC, u.username ASC`,
    )
    .all() as unknown as Array<PublicUserRow & {
    must_change_password: number;
    recovery_codes_remaining: number;
  }>;
  return rows.map((row) => ({
    ...toPublicUser(row),
    mustChangePassword: Boolean(row.must_change_password),
    recoveryCodesRemaining: row.recovery_codes_remaining,
  }));
}

export function toUserState(row: UserStateRow): UserState {
  return {
    ...toPublicUser(row),
    userId: row.id,
    status: row.manual_status,
    manualStatus: row.manual_status,
    statusText: row.status_text,
    lastActiveAt: row.last_active_at,
  };
}

export function listUserStateRows(db: DB): UserStateRow[] {
  return db
    .prepare(
      `SELECT id, username, display_name, role, avatar_color, avatar_version, status_text,
              manual_status, last_active_at
         FROM users WHERE deleted_at IS NULL ORDER BY display_name ASC, username ASC`,
    )
    .all() as unknown as UserStateRow[];
}

export function getUserStateRow(db: DB, id: string): UserStateRow | undefined {
  return db
    .prepare(
      `SELECT id, username, display_name, role, avatar_color, avatar_version, status_text,
              manual_status, last_active_at
         FROM users WHERE id = ? AND deleted_at IS NULL`,
    )
    .get(id) as UserStateRow | undefined;
}

export function countAdmins(db: DB): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND deleted_at IS NULL")
    .get() as {
    n: number;
  };
  return row.n;
}

export interface DeletedUserEphemeralRows {
  notificationsRemoved: number;
  notificationSettingsRemoved: number;
  readReceiptsRemoved: number;
  directoryViewsRemoved: number;
  communityPreferencesRemoved: number;
  communityViewsRemoved: number;
  communityVotesRemoved: number;
}

export interface DeletedUserHousekeeping extends DeletedUserEphemeralRows {
  userId: string;
  username: string;
  /** Stored avatar file to unlink after the transaction commits. */
  avatarFile: string | null;
  sessionsRemoved: number;
  recoveryCodesRemoved: number;
  channelMembershipsRemoved: number;
  /** Direct-message rows kept so the other participant retains the conversation. */
  dmMembershipsKept: number;
}

function emptyEphemeralRows(): DeletedUserEphemeralRows {
  return {
    notificationsRemoved: 0,
    notificationSettingsRemoved: 0,
    readReceiptsRemoved: 0,
    directoryViewsRemoved: 0,
    communityPreferencesRemoved: 0,
    communityViewsRemoved: 0,
    communityVotesRemoved: 0,
  };
}

function addEphemeralRows(
  target: DeletedUserEphemeralRows,
  source: DeletedUserEphemeralRows,
): void {
  target.notificationsRemoved += source.notificationsRemoved;
  target.notificationSettingsRemoved += source.notificationSettingsRemoved;
  target.readReceiptsRemoved += source.readReceiptsRemoved;
  target.directoryViewsRemoved += source.directoryViewsRemoved;
  target.communityPreferencesRemoved += source.communityPreferencesRemoved;
  target.communityViewsRemoved += source.communityViewsRemoved;
  target.communityVotesRemoved += source.communityVotesRemoved;
}

/**
 * Rows that belong only to one account's experience. These tables declare ON DELETE
 * CASCADE, but account deletion is a tombstone (the users row is kept for message
 * authorship), so the cascade never fires. Clear them explicitly inside the deletion
 * transaction. Message history, uploads, mentions and kept direct-message memberships
 * are deliberately not touched.
 */
function deleteEphemeralUserRows(db: DB, userId: string): DeletedUserEphemeralRows {
  const remove = (table: string): number =>
    Number(db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId).changes);
  // Passkeys are credentials, not preferences: once the account is gone they must not
  // remain usable. The users row is a tombstone, so ON DELETE CASCADE does not fire.
  db.prepare('DELETE FROM user_passkeys WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM passkey_challenges WHERE user_id = ?').run(userId);
  return {
    notificationsRemoved: remove('notifications'),
    notificationSettingsRemoved: remove('user_notification_settings'),
    readReceiptsRemoved: remove('message_reads'),
    directoryViewsRemoved: remove('directory_views'),
    communityPreferencesRemoved: remove('community_gallery_preferences'),
    communityViewsRemoved: remove('community_gallery_views'),
    communityVotesRemoved: remove('community_gallery_votes'),
  };
}

/**
 * Soft-delete an account and finish its housekeeping in one transaction.
 *
 * The users row is kept as the authorship tombstone because messages, uploads and
 * rooms.created_by reference it and history must not disappear. The row is scrubbed:
 * the password becomes unusable, sessions and recovery codes are deleted, channel
 * memberships end, the avatar columns are cleared, the profile is reduced to the
 * username, and `deleted_at` hides it from every live-account query. The tombstone keeps
 * the username so old messages stay attributed, while the live-username uniqueness
 * allows a new account to claim that name with its own id. Direct-message membership
 * rows are intentionally kept so the other person's conversation remains readable; the
 * tombstone renders with the username initial.
 */
export function deleteUserAccount(
  db: DB,
  userId: string,
  at = nowIso(),
): DeletedUserHousekeeping | undefined {
  const row = db
    .prepare('SELECT id, username, avatar_file FROM users WHERE id = ? AND deleted_at IS NULL')
    .get(userId) as
    | { id: string; username: string; avatar_file: string | null }
    | undefined;
  if (!row) return undefined;

  db.exec('BEGIN');
  try {
    const sessionsRemoved = Number(
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId).changes,
    );
    const recoveryCodesRemoved = Number(
      db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId).changes,
    );
    const channelMembershipsRemoved = Number(
      db
        .prepare(
          `DELETE FROM room_members
            WHERE user_id = ?
              AND room_id IN (SELECT id FROM rooms WHERE kind = 'channel')`,
        )
        .run(userId).changes,
    );
    const dmMembershipsKept = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM room_members m JOIN rooms r ON r.id = m.room_id
              WHERE m.user_id = ? AND r.kind = 'dm'`,
          )
          .get(userId) as { n: number }
      ).n,
    );
    const ephemeral = deleteEphemeralUserRows(db, userId);
    db.prepare(
      `UPDATE users
          SET deleted_at = ?,
              display_name = username,
              password_hash = ?,
              must_change_password = 0,
              password_changed_at = NULL,
              status_text = NULL,
              manual_status = 'offline',
              last_active_at = NULL,
              avatar_file = NULL,
              avatar_mime = NULL,
              avatar_version = NULL,
              email = NULL
        WHERE id = ? AND deleted_at IS NULL`,
    ).run(at, crypto.randomBytes(32).toString('hex'), userId);
    db.exec('COMMIT');
    return {
      userId,
      username: row.username,
      avatarFile: row.avatar_file,
      sessionsRemoved,
      recoveryCodesRemoved,
      channelMembershipsRemoved,
      dmMembershipsKept,
      ...ephemeral,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Clean up rows left behind by accounts deleted before the explicit housekeeping above
 * existed. The tombstone stays; only per-account preferences and ephemeral records go.
 */
export function purgeDeletedUserHousekeeping(db: DB): DeletedUserEphemeralRows {
  const tombstones = db
    .prepare('SELECT id FROM users WHERE deleted_at IS NOT NULL')
    .all() as unknown as Array<{ id: string }>;
  const total = emptyEphemeralRows();
  if (tombstones.length === 0) return total;
  const ownTransaction = !(db as unknown as { isTransaction?: boolean }).isTransaction;
  if (ownTransaction) db.exec('BEGIN');
  try {
    for (const row of tombstones) {
      addEphemeralRows(total, deleteEphemeralUserRows(db, row.id));
    }
    if (ownTransaction) db.exec('COMMIT');
    return total;
  } catch (error) {
    if (ownTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The original error is the useful one.
      }
    }
    throw error;
  }
}

export interface SessionRow {
  token_hash: string;
  user_id: string;
  created_at: string;
  expires_at: string;
}

export function createSession(
  db: DB,
  input: { tokenHash: string; userId: string; expiresAt: string; userAgent?: string | null },
): void {
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
  ).run(input.tokenHash, input.userId, nowIso(), input.expiresAt, input.userAgent ?? null);
}

export function findSession(db: DB, tokenHash: string): SessionRow | undefined {
  return db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash) as
    | SessionRow
    | undefined;
}

export function deleteSession(db: DB, tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string | null;
}

export function listSessionsForUser(db: DB, userId: string, at = nowIso()): SessionInfo[] {
  const rows = db
    .prepare(
      `SELECT token_hash, created_at, expires_at, user_agent
         FROM sessions WHERE user_id = ? AND expires_at > ?
        ORDER BY created_at DESC`,
    )
    .all(userId, at) as unknown as Array<{
    token_hash: string;
    created_at: string;
    expires_at: string;
    user_agent: string | null;
  }>;
  return rows.map((row) => ({
    id: row.token_hash,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    userAgent: row.user_agent,
  }));
}

export function deleteSessionForUser(db: DB, userId: string, id: string): number {
  return Number(
    db.prepare('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?').run(id, userId).changes,
  );
}

export function deleteAllSessionsForUser(db: DB, userId: string): number {
  return Number(db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId).changes);
}

export function deleteOtherSessionsForUser(
  db: DB,
  userId: string,
  keepTokenHash: string,
): number {
  return Number(
    db
      .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?')
      .run(userId, keepTokenHash).changes,
  );
}

export function deleteExpiredSessions(db: DB, at = nowIso()): number {
  return Number(db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(at).changes);
}

export function sessionUser(db: DB, tokenHash: string, at = nowIso()): PublicUser | undefined {
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.avatar_color, u.avatar_version
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ? AND u.deleted_at IS NULL`,
    )
    .get(tokenHash, at) as PublicUserRow | undefined;
  return row ? toPublicUser(row) : undefined;
}

interface RoomRow {
  id: string;
  name: string;
  display_name: string;
  kind: 'channel' | 'dm';
  topic: string | null;
  created_at: string;
  created_by: string;
  is_private: number;
  icon_file: string | null;
  icon_mime: string | null;
  icon_version: string | null;
  is_favorite: number;
  joined?: number;
  unread_count?: number | bigint;
  mention_count?: number | bigint;
  last_message_at?: string | null;
  last_read_at?: string | null;
  member_count?: number | bigint;
  message_count?: number | bigint;
}

function toRoom(row: RoomRow, otherUser: PublicUser | null = null): Room {
  const iconUrl =
    row.icon_file && row.icon_version
      ? `/api/rooms/${row.id}/icon?v=${encodeURIComponent(row.icon_version)}`
      : null;
  return {
    id: row.id,
    name: row.name,
    displayName: otherUser?.displayName ?? row.display_name,
    kind: row.kind,
    topic: row.topic,
    isPrivate: row.is_private === 1,
    iconUrl,
    joined: row.joined === undefined ? true : row.joined === 1,
    createdBy: row.created_by,
    isFavorite: row.is_favorite === 1,
    createdAt: row.created_at,
    unreadCount: Number(row.unread_count ?? 0),
    mentionCount: Number(row.mention_count ?? 0),
    lastReadAt: row.last_read_at ?? null,
    lastMessageAt: row.last_message_at ?? null,
    otherUser,
  };
}

function otherUserForDm(db: DB, roomId: string, userId: string): PublicUser | undefined {
  // Deliberately includes a tombstoned account: deleting one side of a DM must not erase
  // the conversation from the other person's sidebar. The tombstone renders as the
  // username with the stock initial because its avatar columns were cleared at deletion.
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.avatar_color, u.avatar_version
         FROM room_members m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ? AND m.user_id <> ?
        ORDER BY m.joined_at ASC LIMIT 1`,
    )
    .get(roomId, userId) as PublicUserRow | undefined;
  if (row) return toPublicUser(row);

  // The other person left the DM but the conversation stays in this person's sidebar, so
  // the room still has to name them. A DM's two ids are encoded in its deterministic name
  // (`dm:<lower-id>:<higher-id>`); reading the other id keeps the title and avatar correct
  // without keeping a membership row that would keep delivering room events to the leaver.
  const room = db.prepare('SELECT name FROM rooms WHERE id = ?').get(roomId) as
    | { name: string }
    | undefined;
  const match = /^dm:([^:]+):([^:]+)$/.exec(room?.name ?? '');
  const first = match?.[1];
  const second = match?.[2];
  if (!first || !second) return undefined;
  const otherId = first === userId ? second : first;
  const other = db
    .prepare(
      `SELECT id, username, display_name, role, avatar_color, avatar_version
         FROM users WHERE id = ?`,
    )
    .get(otherId) as PublicUserRow | undefined;
  return other ? toPublicUser(other) : undefined;
}

export function createRoom(
  db: DB,
  input: {
    name: string;
    displayName: string;
    kind?: 'channel' | 'dm';
    topic?: string | null;
    isPrivate?: boolean;
    createdBy: string;
    createdAt?: string;
  },
): Room {
  const id = crypto.randomUUID();
  const createdAt = input.createdAt ?? nowIso();
  const name = input.name.trim();
  const isPrivate = input.isPrivate ?? true;
  db.prepare(
    `INSERT INTO rooms (id, name, name_lower, display_name, kind, topic, created_by, created_at, is_private)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    name,
    name.toLowerCase(),
    input.displayName,
    input.kind ?? 'channel',
    input.topic ?? null,
    input.createdBy,
    createdAt,
    isPrivate ? 1 : 0,
  );
  return {
    id,
    name,
    displayName: input.displayName,
    kind: input.kind ?? 'channel',
    topic: input.topic ?? null,
    isPrivate,
    iconUrl: null,
    joined: true,
    createdBy: input.createdBy,
    isFavorite: false,
    createdAt,
    unreadCount: 0,
    mentionCount: 0,
    lastReadAt: null,
    lastMessageAt: null,
    otherUser: null,
  };
}

export function addRoomMember(
  db: DB,
  input: {
    roomId: string;
    userId: string;
    isFavorite?: boolean;
    joinedAt?: string;
    lastReadAt?: string | null;
  },
): void {
  db.prepare(
    'INSERT INTO room_members (room_id, user_id, joined_at, is_favorite, last_read_at) VALUES (?, ?, ?, ?, ?)',
  ).run(
    input.roomId,
    input.userId,
    input.joinedAt ?? nowIso(),
    input.isFavorite ? 1 : 0,
    input.lastReadAt ?? null,
  );
}

export function addRoomMemberIfMissing(
  db: DB,
  input: {
    roomId: string;
    userId: string;
    isFavorite?: boolean;
    joinedAt?: string;
    lastReadAt?: string | null;
  },
): void {
  db.prepare(
    'INSERT OR IGNORE INTO room_members (room_id, user_id, joined_at, is_favorite, last_read_at) VALUES (?, ?, ?, ?, ?)',
  ).run(
    input.roomId,
    input.userId,
    input.joinedAt ?? nowIso(),
    input.isFavorite ? 1 : 0,
    input.lastReadAt ?? null,
  );
}

const ROOM_COLUMNS = `r.id, r.name, r.display_name, r.kind, r.topic, r.created_at,
  r.created_by, r.is_private, r.icon_file, r.icon_mime, r.icon_version`;

export function findRoomByName(db: DB, name: string): Room | undefined {
  const row = db
    .prepare(
      `SELECT ${ROOM_COLUMNS}, 0 AS is_favorite, 1 AS joined
         FROM rooms r WHERE r.name_lower = ?`,
    )
    .get(name.trim().toLowerCase()) as RoomRow | undefined;
  return row ? toRoom(row) : undefined;
}

export function getRoomById(db: DB, id: string): Room | undefined {
  const row = db
    .prepare(
      `SELECT ${ROOM_COLUMNS}, 0 AS is_favorite, 1 AS joined
         FROM rooms r WHERE r.id = ?`,
    )
    .get(id) as RoomRow | undefined;
  return row ? toRoom(row) : undefined;
}

export function setRoomFavorite(db: DB, roomId: string, userId: string, favorite: boolean): void {
  db.prepare('UPDATE room_members SET is_favorite = ? WHERE room_id = ? AND user_id = ?').run(
    favorite ? 1 : 0,
    roomId,
    userId,
  );
}

export function markRoomRead(db: DB, roomId: string, userId: string, at = nowIso()): number {
  return Number(
    db
      .prepare('UPDATE room_members SET last_read_at = ? WHERE room_id = ? AND user_id = ?')
      .run(at, roomId, userId).changes,
  );
}

/** Move a read marker forward without ever moving it backwards (used by the sender hook). */
export function advanceRoomRead(db: DB, roomId: string, userId: string, at: string): number {
  return Number(
    db
      .prepare(
        `UPDATE room_members
            SET last_read_at = CASE
                  WHEN last_read_at IS NULL OR last_read_at < ? THEN ?
                  ELSE last_read_at
                END
          WHERE room_id = ? AND user_id = ?`,
      )
      .run(at, at, roomId, userId).changes,
  );
}

const ROOM_FOR_USER_SELECT = `
  SELECT ${ROOM_COLUMNS}, m.is_favorite, m.last_read_at,
         CASE WHEN m.user_id IS NULL THEN 0 ELSE 1 END AS joined,
         CASE WHEN m.user_id IS NULL THEN 0 ELSE
           (SELECT COUNT(*) FROM messages msg
             WHERE msg.room_id = r.id AND msg.deleted_at IS NULL AND msg.user_id <> ?
               AND (m.last_read_at IS NULL OR msg.created_at > m.last_read_at))
         END AS unread_count,
         CASE WHEN m.user_id IS NULL THEN 0 ELSE
           (SELECT COUNT(*) FROM message_mentions mm JOIN messages msg ON msg.id = mm.message_id
             WHERE mm.user_id = ? AND msg.room_id = r.id AND msg.deleted_at IS NULL
               AND (m.last_read_at IS NULL OR msg.created_at > m.last_read_at))
         END AS mention_count,
         (SELECT MAX(msg.created_at) FROM messages msg
           WHERE msg.room_id = r.id AND msg.deleted_at IS NULL) AS last_message_at
    FROM rooms r
    LEFT JOIN room_members m ON m.room_id = r.id AND m.user_id = ?`;

function roomsForRows(db: DB, rows: RoomRow[], userId: string): Room[] {
  return rows.map((row) =>
    toRoom(row, row.kind === 'dm' ? otherUserForDm(db, row.id, userId) ?? null : null),
  );
}

const ROOM_PREVIEW_MAX_LENGTH = 120;

interface RoomPreviewRow {
  roomId: string;
  body: string;
  alias: string | null;
  authorDisplayName: string;
  username: string;
  filename: string | null;
  mime: string | null;
}

function attachmentPreviewLabel(mime: string | null): string {
  const type = (mime ?? '').toLowerCase();
  if (type.startsWith('image/')) return 'Photo';
  if (type.startsWith('video/')) return 'Video';
  return 'File';
}

function richTokenText(tokens: RichToken[]): string {
  return tokens
    .map((token) =>
      token.type === 'strong' ||
      token.type === 'emphasis' ||
      token.type === 'strike'
        ? richTokenText(token.children)
        : token.text,
    )
    .join('');
}

function markdownPlainText(blocks: MarkdownBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'paragraph':
          return block.lines.map(richTokenText).join(' ');
        case 'heading':
          return richTokenText(block.inlines);
        case 'code':
          return block.text;
        case 'quote':
          return markdownPlainText(block.blocks);
        case 'list':
          return block.items
            .map((item) => {
              const text = markdownPlainText(item.blocks);
              return item.checked === undefined ? text : `${item.checked ? '☑' : '☐'} ${text}`;
            })
            .join(' ');
        case 'table':
          return [
            ...block.header.map(richTokenText),
            ...block.rows.flatMap((row) => row.map(richTokenText)),
          ].join(' ');
        case 'rule':
          return '';
      }
      return '';
    })
    .join(' ');
}

function previewFromLatestMessage(row: RoomPreviewRow): string {
  const parsed = markdownPlainText(parseMarkdown(row.body)).replace(/\s+/g, ' ').trim();
  const body = (parsed || row.body.replace(/\s+/g, ' ').trim()).trim();
  // An attachment-only message stores the first filename as its body. Show the
  // attachment's kind instead of echoing that filename back as a caption.
  if (row.filename && body === row.filename.trim()) {
    return attachmentPreviewLabel(row.mime);
  }
  if (!body) return attachmentPreviewLabel(row.mime);
  if (body.length <= ROOM_PREVIEW_MAX_LENGTH) return body;
  return `${body.slice(0, ROOM_PREVIEW_MAX_LENGTH - 1).trimEnd()}…`;
}

/**
 * Add the optional preview fields to a room list page in one batched query. The
 * latest message is chosen with the same ordering rule as message history, and
 * deleted messages are skipped. Membership is already enforced by the room query
 * the caller used; this only decorates rooms it is handed.
 */
function attachRoomPreviews(db: DB, rooms: Room[]): Room[] {
  if (rooms.length === 0) return rooms;
  // Only joined rooms may expose a snippet. A public channel the viewer has not
  // joined is in the sidebar so it can be joined, but its message text is not.
  const previewIds = rooms.filter((room) => room.joined).map((room) => room.id);
  if (previewIds.length === 0) {
    return rooms.map((room) => ({ ...room, lastMessagePreview: null, lastMessageAuthor: null }));
  }
  const placeholders = previewIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT m.room_id AS roomId, m.body, m.alias,
              u.display_name AS authorDisplayName, u.username,
              (SELECT up.filename FROM message_uploads mu
                 JOIN uploads up ON up.id = mu.upload_id
                WHERE mu.message_id = m.id
                ORDER BY mu.position ASC LIMIT 1) AS filename,
              (SELECT up.mime FROM message_uploads mu
                 JOIN uploads up ON up.id = mu.upload_id
                WHERE mu.message_id = m.id
                ORDER BY mu.position ASC LIMIT 1) AS mime
         FROM messages m JOIN users u ON u.id = m.user_id
        WHERE m.deleted_at IS NULL
          AND m.room_id IN (${placeholders})
          AND m.id = (
            SELECT m2.id FROM messages m2
             WHERE m2.room_id = m.room_id AND m2.deleted_at IS NULL
             ORDER BY m2.created_at DESC, m2.id DESC LIMIT 1
          )`,
    )
    .all(...previewIds) as unknown as RoomPreviewRow[];
  const byRoom = new Map<string, RoomPreviewRow>();
  for (const row of rows) byRoom.set(row.roomId, row);
  return rooms.map((room) => {
    const latest = byRoom.get(room.id);
    if (!latest) return { ...room, lastMessagePreview: null, lastMessageAuthor: null };
    return {
      ...room,
      lastMessagePreview: previewFromLatestMessage(latest),
      lastMessageAuthor: latest.alias?.trim() || latest.authorDisplayName || latest.username,
    };
  });
}

export function listRoomsForUser(db: DB, userId: string): Room[] {
  const rows = db
    .prepare(
      `${ROOM_FOR_USER_SELECT}
        WHERE (r.kind = 'channel' AND (m.user_id IS NOT NULL OR r.is_private = 0))
           OR (r.kind = 'dm' AND m.user_id IS NOT NULL)
        ORDER BY COALESCE(m.is_favorite, 0) DESC, r.created_at ASC, r.rowid ASC`,
    )
    .all(userId, userId, userId) as unknown as RoomRow[];
  return attachRoomPreviews(db, roomsForRows(db, rows, userId));
}

/**
 * The Directory page's channel list: every channel the viewer may see, with its current
 * member count. Direct messages are not discoverable and never appear here. A public
 * channel is listed for everyone; a private channel for its members and, because an admin
 * must be able to find every channel in the workspace, for an admin even when the admin
 * has left it.
 */
export function listDirectoryForUser(
  db: DB,
  userId: string,
  options: { isAdmin?: boolean } = {},
): DirectoryChannel[] {
  const rows = db
    .prepare(
      `${ROOM_FOR_USER_SELECT}
        WHERE r.kind = 'channel'
          AND (m.user_id IS NOT NULL OR r.is_private = 0 OR ? = 1)
        ORDER BY COALESCE(m.is_favorite, 0) DESC, r.created_at ASC, r.rowid ASC`,
    )
    .all(userId, userId, userId, options.isAdmin ? 1 : 0) as unknown as RoomRow[];
  return roomsForRows(db, rows, userId).map((room) => ({
    ...room,
    memberCount: countRoomMembers(db, room.id),
  }));
}

export function getDirectorySeenAt(db: DB, userId: string): string | undefined {
  const row = db
    .prepare('SELECT seen_at FROM directory_views WHERE user_id = ?')
    .get(userId) as { seen_at: string } | undefined;
  return row?.seen_at;
}

/**
 * Advance the viewer's Directory marker. The marker is per account and survives sign-in
 * from another browser; a missing row means "compare against the account creation time".
 */
export function markDirectorySeen(db: DB, userId: string, at = nowIso()): void {
  db.prepare(
    `INSERT INTO directory_views (user_id, seen_at) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET seen_at = excluded.seen_at`,
  ).run(userId, at);
}

/**
 * Whether a channel available to this viewer is newer than their last Directory visit.
 * The first visit for an account compares against the account itself, so channels that
 * existed before the person arrived never count as new.
 */
export function directoryHasNew(
  db: DB,
  userId: string,
  options: { isAdmin?: boolean } = {},
): boolean {
  const seenAt =
    getDirectorySeenAt(db, userId) ??
    (
      db.prepare('SELECT created_at FROM users WHERE id = ?').get(userId) as
        | { created_at: string }
        | undefined
    )?.created_at;
  if (!seenAt) return false;
  const row = db
    .prepare(
      `SELECT EXISTS(
         SELECT 1 FROM rooms r
           LEFT JOIN room_members m ON m.room_id = r.id AND m.user_id = ?
          WHERE r.kind = 'channel'
            AND (m.user_id IS NOT NULL OR r.is_private = 0 OR ? = 1)
            AND r.created_at > ?
       ) AS n`,
    )
    .get(userId, options.isAdmin ? 1 : 0, seenAt) as { n: number };
  return row.n === 1;
}

export function getRoomForUser(db: DB, userId: string, roomId: string): Room | undefined {
  const row = db
    .prepare(`${ROOM_FOR_USER_SELECT} WHERE m.user_id = ? AND r.id = ?`)
    .get(userId, userId, userId, userId, roomId) as RoomRow | undefined;
  if (!row) return undefined;
  return toRoom(row, row.kind === 'dm' ? otherUserForDm(db, row.id, userId) ?? null : null);
}

export function listRoomIdsForUser(db: DB, userId: string): string[] {
  const rows = db
    .prepare('SELECT room_id FROM room_members WHERE user_id = ?')
    .all(userId) as Array<{ room_id: string }>;
  return rows.map((row) => row.room_id);
}

export function isRoomMember(db: DB, userId: string, roomId: string): boolean {
  return (
    db.prepare('SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?').get(roomId, userId) !==
    undefined
  );
}

export function countRoomMembers(db: DB, roomId: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM room_members m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ? AND u.deleted_at IS NULL`,
    )
    .get(roomId) as { n: number };
  return row.n;
}

export function listRoomMembers(db: DB, roomId: string): PublicUser[] {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.avatar_color, u.avatar_version
         FROM room_members m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ? AND u.deleted_at IS NULL
        ORDER BY u.display_name ASC, u.username ASC`,
    )
    .all(roomId) as unknown as PublicUserRow[];
  return rows.map(toPublicUser);
}

export function removeRoomMember(db: DB, roomId: string, userId: string): number {
  return Number(
    db.prepare('DELETE FROM room_members WHERE room_id = ? AND user_id = ?').run(roomId, userId)
      .changes,
  );
}

export interface LeaveRoomResult {
  left: boolean;
  /** The remaining member made the channel owner, or null when no transfer was needed. */
  ownerTransferredTo: string | null;
}

/**
 * Remove one membership without touching any message, upload, mention or receipt row:
 * history belongs to the room, not to the person leaving. A channel whose creator leaves
 * passes ownership to its longest-standing remaining member so the room keeps a manager
 * and its private allowlist stays editable. DMs have no owner; their membership is just
 * the pair who can see the history.
 */
export function leaveRoom(db: DB, roomId: string, userId: string): LeaveRoomResult {
  const room = db
    .prepare('SELECT kind, created_by FROM rooms WHERE id = ?')
    .get(roomId) as { kind: 'channel' | 'dm'; created_by: string } | undefined;
  if (!room) return { left: false, ownerTransferredTo: null };
  const member = db
    .prepare('SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?')
    .get(roomId, userId);
  if (!member) return { left: false, ownerTransferredTo: null };

  let ownerTransferredTo: string | null = null;
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM room_members WHERE room_id = ? AND user_id = ?').run(roomId, userId);
    if (room.kind === 'channel' && room.created_by === userId) {
      const next = db
        .prepare(
          `SELECT m.user_id FROM room_members m JOIN users u ON u.id = m.user_id
            WHERE m.room_id = ? AND u.deleted_at IS NULL
            ORDER BY m.joined_at ASC, m.rowid ASC LIMIT 1`,
        )
        .get(roomId) as { user_id: string } | undefined;
      if (next) {
        db.prepare('UPDATE rooms SET created_by = ? WHERE id = ?').run(next.user_id, roomId);
        ownerTransferredTo = next.user_id;
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { left: true, ownerTransferredTo };
}

export function updateRoom(
  db: DB,
  roomId: string,
  input: { displayName?: string; topic?: string | null; isPrivate?: boolean },
): number {
  const current = getRoomById(db, roomId);
  if (!current) return 0;
  return Number(
    db
      .prepare('UPDATE rooms SET display_name = ?, topic = ?, is_private = ? WHERE id = ?')
      .run(
        input.displayName ?? current.displayName,
        input.topic === undefined ? current.topic : input.topic,
        (input.isPrivate ?? current.isPrivate) ? 1 : 0,
        roomId,
      ).changes,
  );
}

/** Put the room's allowlist exactly in `userIds`; existing join dates are kept. */
export function setRoomMembers(db: DB, roomId: string, userIds: string[]): void {
  const desired = new Set(userIds);
  const current = listRoomMembers(db, roomId).map((member) => member.id);
  db.exec('BEGIN');
  try {
    const remove = db.prepare('DELETE FROM room_members WHERE room_id = ? AND user_id = ?');
    for (const userId of current) {
      if (!desired.has(userId)) remove.run(roomId, userId);
    }
    for (const userId of desired) {
      if (!current.includes(userId)) addRoomMemberIfMissing(db, { roomId, userId });
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export interface RoomInviteRow {
  id: string;
  roomId: string;
  tokenHash: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

/** Store a new invite link. The caller keeps the raw token; only its hash is persisted. */
export function createRoomInvite(
  db: DB,
  input: {
    roomId: string;
    tokenHash: string;
    createdBy: string;
    expiresAt: string;
    createdAt?: string;
  },
): void {
  db.prepare(
    `INSERT INTO room_invites (id, room_id, token_hash, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    input.roomId,
    input.tokenHash,
    input.createdBy,
    input.createdAt ?? nowIso(),
    input.expiresAt,
  );
}

/** Resolve an invite by the hash of the token in the URL. Expiry/revocation is checked by the route. */
export function findRoomInviteByHash(db: DB, tokenHash: string): RoomInviteRow | undefined {
  const row = db
    .prepare(
      `SELECT id, room_id AS roomId, token_hash AS tokenHash, created_by AS createdBy,
              created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt
         FROM room_invites WHERE token_hash = ?`,
    )
    .get(tokenHash) as RoomInviteRow | undefined;
  return row;
}

export interface RoomIconRow {
  file: string;
  mime: string;
  version: string;
}

export function getRoomIcon(db: DB, roomId: string): RoomIconRow | undefined {
  const row = db
    .prepare('SELECT icon_file AS file, icon_mime AS mime, icon_version AS version FROM rooms WHERE id = ?')
    .get(roomId) as { file: string | null; mime: string | null; version: string | null } | undefined;
  if (!row?.file || !row.mime || !row.version) return undefined;
  return { file: row.file, mime: row.mime, version: row.version };
}

/** Store a new icon and return the previous stored file name, if any. */
export function setRoomIcon(db: DB, roomId: string, icon: RoomIconRow): string | null {
  const previous = getRoomIcon(db, roomId)?.file ?? null;
  db.prepare('UPDATE rooms SET icon_file = ?, icon_mime = ?, icon_version = ? WHERE id = ?').run(
    icon.file,
    icon.mime,
    icon.version,
    roomId,
  );
  return previous;
}

/** Remove the icon and return the stored file name so the caller can unlink it. */
export function clearRoomIcon(db: DB, roomId: string): string | null {
  const previous = getRoomIcon(db, roomId)?.file ?? null;
  db.prepare('UPDATE rooms SET icon_file = NULL, icon_mime = NULL, icon_version = NULL WHERE id = ?').run(
    roomId,
  );
  return previous;
}

export function deleteRoom(db: DB, roomId: string): number {
  return Number(db.prepare('DELETE FROM rooms WHERE id = ?').run(roomId).changes);
}

export interface UserAvatarRow {
  file: string;
  mime: string;
  version: string;
}

export function getUserAvatar(db: DB, userId: string): UserAvatarRow | undefined {
  const row = db
    .prepare(
      'SELECT avatar_file AS file, avatar_mime AS mime, avatar_version AS version FROM users WHERE id = ?',
    )
    .get(userId) as { file: string | null; mime: string | null; version: string | null } | undefined;
  if (!row?.file || !row.mime || !row.version) return undefined;
  return { file: row.file, mime: row.mime, version: row.version };
}

/** Store a new avatar and return the previous stored file name, if any. */
export function setUserAvatar(db: DB, userId: string, avatar: UserAvatarRow): string | null {
  const previous = getUserAvatar(db, userId)?.file ?? null;
  db.prepare(
    'UPDATE users SET avatar_file = ?, avatar_mime = ?, avatar_version = ? WHERE id = ?',
  ).run(avatar.file, avatar.mime, avatar.version, userId);
  return previous;
}

/** Remove the avatar and return the stored file name so the caller can unlink it. */
export function clearUserAvatar(db: DB, userId: string): string | null {
  const previous = getUserAvatar(db, userId)?.file ?? null;
  db.prepare(
    'UPDATE users SET avatar_file = NULL, avatar_mime = NULL, avatar_version = NULL WHERE id = ?',
  ).run(userId);
  return previous;
}

export function listAllRooms(db: DB): RoomWithCounts[] {
  const rows = db
    .prepare(
      `SELECT ${ROOM_COLUMNS}, 0 AS is_favorite, 1 AS joined,
              (SELECT COUNT(*) FROM room_members rm WHERE rm.room_id = r.id) AS member_count,
              (SELECT COUNT(*) FROM messages msg WHERE msg.room_id = r.id AND msg.deleted_at IS NULL) AS message_count,
              (SELECT MAX(msg.created_at) FROM messages msg WHERE msg.room_id = r.id AND msg.deleted_at IS NULL) AS last_message_at
         FROM rooms r ORDER BY r.created_at ASC, r.rowid ASC`,
    )
    .all() as unknown as RoomRow[];
  return rows.map((row) => ({
    ...toRoom(row),
    memberCount: Number(row.member_count ?? 0),
    messageCount: Number(row.message_count ?? 0),
  }));
}

export function findOrCreateDm(db: DB, requesterId: string, otherId: string): Room {
  if (requesterId === otherId) throw new Error('cannot create a DM with yourself');
  const other = getPublicUser(db, otherId);
  if (!other) throw new Error('user not found');
  const name = `dm:${[requesterId, otherId].sort().join(':')}`;
  let room = findRoomByName(db, name);
  if (!room) {
    db.exec('BEGIN');
    try {
      room = createRoom(db, {
        name,
        displayName: 'Direct message',
        kind: 'dm',
        createdBy: requesterId,
      });
      addRoomMember(db, { roomId: room.id, userId: requesterId });
      addRoomMember(db, { roomId: room.id, userId: otherId });
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } else {
    addRoomMemberIfMissing(db, { roomId: room.id, userId: requesterId });
    addRoomMemberIfMissing(db, { roomId: room.id, userId: otherId });
  }
  const result = getRoomForUser(db, requesterId, room.id);
  if (!result) throw new Error('DM room could not be read back');
  return result;
}

const MESSAGE_SELECT = `
  SELECT m.id, m.room_id AS roomId, m.body, m.alias, m.avatar_url AS avatarUrl, m.created_at AS createdAt, m.edited_at AS editedAt,
         u.id AS authorId, u.username, u.display_name AS authorDisplayName, u.role, u.avatar_color AS avatarColor,
         u.avatar_version AS authorAvatarVersion
    FROM messages m JOIN users u ON u.id = m.user_id`;

interface MessageRow {
  id: string;
  roomId: string;
  body: string;
  alias: string | null;
  avatarUrl: string | null;
  createdAt: string;
  editedAt: string | null;
  authorId: string;
  username: string;
  authorDisplayName: string;
  role: Role;
  avatarColor: string;
  authorAvatarVersion: string | null;
  roomName?: string;
  roomDisplayName?: string;
  roomKind?: 'channel' | 'dm';
}

function toMessage(row: MessageRow): Message {
  const author: MessageAuthor = {
    id: row.authorId,
    username: row.username,
    displayName: row.authorDisplayName,
    role: row.role,
    avatarColor: row.avatarColor,
    avatarUrl: userAvatarUrl(row.authorId, row.authorAvatarVersion),
  };
  return {
    id: row.id,
    roomId: row.roomId,
    body: row.body,
    alias: row.alias ?? null,
    avatarUrl: row.avatarUrl ?? null,
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    author,
    mentions: [],
    attachments: [],
    attachment: null,
    readByEveryone: false,
  };
}

/**
 * Fill the attachment arrays in one batched query, newest page or not. A message can
 * carry several uploads now; `attachment` mirrors the first for older clients.
 */
function attachAttachments(db: DB, messages: Message[]): Message[] {
  if (messages.length === 0) return messages;
  const placeholders = messages.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT mu.message_id AS messageId, up.id, up.filename, up.mime, up.size
         FROM message_uploads mu JOIN uploads up ON up.id = mu.upload_id
        WHERE mu.message_id IN (${placeholders})
        ORDER BY mu.message_id ASC, mu.position ASC`,
    )
    .all(...messages.map((message) => message.id)) as unknown as Array<{
    messageId: string;
    id: string;
    filename: string;
    mime: string;
    size: number | bigint;
  }>;
  const byMessage = new Map<string, MessageAttachment[]>();
  for (const row of rows) {
    const list = byMessage.get(row.messageId) ?? [];
    list.push({
      id: row.id,
      filename: row.filename,
      mime: row.mime,
      size: Number(row.size),
      url: `/uploads/${row.id}`,
    });
    byMessage.set(row.messageId, list);
  }
  return messages.map((message) => {
    const attachments = byMessage.get(message.id) ?? [];
    return { ...message, attachments, attachment: attachments[0] ?? null };
  });
}

function attachMentions(db: DB, messages: Message[]): Message[] {
  if (messages.length === 0) return messages;
  const placeholders = messages.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT mm.message_id AS messageId, u.id, u.username, u.display_name AS displayName
         FROM message_mentions mm JOIN users u ON u.id = mm.user_id
        WHERE mm.message_id IN (${placeholders})`,
    )
    .all(...messages.map((message) => message.id)) as unknown as Array<{
    messageId: string;
    id: string;
    username: string;
    displayName: string;
  }>;
  const byMessage = new Map<string, MessageMention[]>();
  for (const row of rows) {
    const list = byMessage.get(row.messageId) ?? [];
    list.push({ id: row.id, username: row.username, displayName: row.displayName });
    byMessage.set(row.messageId, list);
  }
  const pointByRoom = new Map<string, string | null>();
  for (const message of messages) {
    if (!pointByRoom.has(message.roomId)) {
      pointByRoom.set(message.roomId, roomReadPoint(db, message.roomId));
    }
  }
  return messages.map((message) => ({
    ...message,
    mentions: byMessage.get(message.id) ?? [],
    readByEveryone: readByEveryoneAt(
      pointByRoom.get(message.roomId) ?? null,
      message.createdAt,
    ),
  }));
}

/** Attach uploads, mentions and read state to bare message rows. */
function hydrateMessages(db: DB, messages: Message[]): Message[] {
  return attachMentions(db, attachAttachments(db, messages));
}

/** Rows for the Detailed Read Receipts modal, newest reader order (sender first by time). */
export function listMessageReadReceipts(db: DB, messageId: string): MessageReceipt[] {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.avatar_color, u.avatar_version,
              mr.read_at AS readAt
         FROM message_reads mr JOIN users u ON u.id = mr.user_id
        WHERE mr.message_id = ? AND u.id <> ?
        ORDER BY mr.read_at ASC, u.username_lower ASC`,
    )
    .all(messageId, aiBotId(db) ?? '') as unknown as Array<UserRow & { readAt: string }>;
  return rows.map((row) => ({ user: toPublicUser(row), readAt: row.readAt }));
}

const MENTION_PATTERN = /(^|[\s([{])@([a-z0-9][a-z0-9._-]{0,31})/gi;

export function parseMentionUsernames(body: string): string[] {
  const names = new Set<string>();
  MENTION_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_PATTERN.exec(body)) !== null) {
    const username = match[2];
    if (username) names.add(username.toLowerCase());
  }
  return [...names];
}

function writeMessageMentions(db: DB, messageId: string, roomId: string, body: string): void {
  db.prepare('DELETE FROM message_mentions WHERE message_id = ?').run(messageId);
  // Room members are the normal mention targets. The AI bot is not a `room_members` row —
  // it posts replies without joining the allowlist — so its handle would otherwise never
  // be recorded, never highlight, and never count unread for the person it names. The
  // bot id, not a fixed username, keeps the mention surface and the AI gate in agreement.
  const members = db
    .prepare(
      `SELECT u.id, u.username_lower FROM users u
        WHERE u.deleted_at IS NULL
          AND (u.id IN (SELECT m.user_id FROM room_members m WHERE m.room_id = ?)
               OR u.id = ?)`,
    )
    .all(roomId, aiBotId(db) ?? '') as unknown as Array<{ id: string; username_lower: string }>;
  if (members.length === 0) return;
  const byName = new Map(members.map((member) => [member.username_lower, member.id]));
  const pattern = /(^|[\s([{])@([a-z0-9][a-z0-9._-]*)/gi;
  const matched = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body)) !== null) {
    let name = (match[2] ?? '').toLowerCase();
    // Trim sentence punctuation (and unknown suffixes) until a member matches.
    while (name.length > 0 && !byName.has(name)) name = name.slice(0, -1);
    const userId = byName.get(name);
    if (userId) matched.add(userId);
  }
  const insert = db.prepare('INSERT OR IGNORE INTO message_mentions (message_id, user_id) VALUES (?, ?)');
  for (const userId of matched) insert.run(messageId, userId);
}

/**
 * Newest page, oldest-first. `before` is the id of the oldest message already loaded;
 * passing it returns the page immediately older than that message.
 */
export function listMessages(
  db: DB,
  roomId: string,
  limit = 50,
  before?: string,
  afterRowId?: number,
): MessagePage {
  let rows: MessageRow[];
  const floorClause = afterRowId === undefined ? '' : ' AND m.rowid > ?';
  const floorParams = afterRowId === undefined ? [] : [afterRowId];
  if (before) {
    const cursor = db
      .prepare(
        'SELECT created_at FROM messages WHERE id = ? AND room_id = ? AND deleted_at IS NULL',
      )
      .get(before, roomId) as { created_at: string } | undefined;
    if (!cursor) return { messages: [], hasMore: false };
    rows = db
      .prepare(
        `${MESSAGE_SELECT}
          WHERE m.room_id = ? AND m.deleted_at IS NULL
            AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))${floorClause}
          ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
      )
      .all(roomId, cursor.created_at, cursor.created_at, before, ...floorParams, limit + 1) as unknown as MessageRow[];
  } else {
    rows = db
      .prepare(
        `${MESSAGE_SELECT} WHERE m.room_id = ? AND m.deleted_at IS NULL${floorClause}
          ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
      )
      .all(roomId, ...floorParams, limit + 1) as unknown as MessageRow[];
  }
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse().map(toMessage);
  return { messages: hydrateMessages(db, page), hasMore };
}

/**
 * The history the AI may remember: messages after the room's last `/ai clear`
 * floor. The room's own message list is unaffected; this is the only reader that
 * applies the boundary, so a clear cannot leak old turns back through a lane.
 */
export function listAiContextMessages(db: DB, roomId: string, limit = 100): Message[] {
  const floor = db
    .prepare('SELECT cleared_before_rowid FROM room_ai_context WHERE room_id = ?')
    .get(roomId) as { cleared_before_rowid: number | bigint } | undefined;
  return listMessages(
    db,
    roomId,
    limit,
    undefined,
    floor ? Number(floor.cleared_before_rowid) : undefined,
  ).messages;
}

export function getMessage(db: DB, id: string): Message | undefined {
  const row = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id) as MessageRow | undefined;
  if (!row) return undefined;
  return hydrateMessages(db, [toMessage(row)])[0];
}

export function insertMessage(
  db: DB,
  input: {
    roomId: string;
    userId: string;
    body: string;
    createdAt?: string;
    /** The single-file spelling, still accepted by internal callers. */
    uploadId?: string | null;
    uploadIds?: string[];
    alias?: string | null;
    avatarUrl?: string | null;
  },
): Message {
  const id = crypto.randomUUID();
  const createdAt = input.createdAt ?? nowIso();
  const uploadIds = input.uploadIds ?? (input.uploadId ? [input.uploadId] : []);
  if (uploadIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new Error(`a message can carry at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments`);
  }
  db.exec('BEGIN');
  try {
    db.prepare(
      'INSERT INTO messages (id, room_id, user_id, body, created_at, alias, avatar_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, input.roomId, input.userId, input.body, createdAt, input.alias ?? null, input.avatarUrl ?? null);
    const attach = db.prepare(
      'INSERT INTO message_uploads (message_id, upload_id, position) VALUES (?, ?, ?)',
    );
    uploadIds.forEach((uploadId, position) => attach.run(id, uploadId, position));
    writeMessageMentions(db, id, input.roomId, input.body);
    // The sender has read their own message; this is the after-save marker move and
    // stops the author holding their own receipt open. Advancing never moves a marker
    // backwards, so seed/import timestamps can't roll a later read state back.
    advanceRoomRead(db, input.roomId, input.userId, createdAt);
    recordSenderReceipt(db, {
      messageId: id,
      roomId: input.roomId,
      userId: input.userId,
      readAt: createdAt,
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const message = getMessage(db, id);
  if (!message) throw new Error(`message ${id} vanished after insert`);
  return message;
}

export function updateMessage(
  db: DB,
  id: string,
  userId: string,
  body: string,
  isAdmin = false,
): Message | undefined {
  db.exec('BEGIN');
  try {
    const owner = db
      .prepare('SELECT user_id FROM messages WHERE id = ? AND deleted_at IS NULL')
      .get(id) as { user_id: string } | undefined;
    if (!owner || (!isAdmin && owner.user_id !== userId)) {
      db.exec('ROLLBACK');
      return undefined;
    }
    const changes = Number(
      db
        .prepare(
          'UPDATE messages SET body = ?, edited_at = ? WHERE id = ? AND deleted_at IS NULL',
        )
        .run(body, nowIso(), id).changes,
    );
    if (changes === 0) {
      db.exec('ROLLBACK');
      return undefined;
    }
    const row = db.prepare('SELECT room_id AS roomId FROM messages WHERE id = ?').get(id) as
      | { roomId: string }
      | undefined;
    if (row) writeMessageMentions(db, id, row.roomId, body);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return getMessage(db, id);
}

export interface SoftDeleteOutcome {
  changes: number;
  /** Upload files the caller must unlink after the transaction commits. */
  storedFiles: string[];
}

/**
 * Delete one message the same way a prune does: soft-delete the row, remove its mentions
 * and notification deliveries, and detach/unlink its attachment. Leaving any of those rows
 * behind creates a reference to content nobody can reach.
 */
export function softDeleteMessage(
  db: DB,
  id: string,
  userId: string,
  isAdmin = false,
): SoftDeleteOutcome {
  db.exec('BEGIN');
  try {
    const owner = db
      .prepare('SELECT user_id FROM messages WHERE id = ? AND deleted_at IS NULL')
      .get(id) as { user_id: string } | undefined;
    if (!owner || (!isAdmin && owner.user_id !== userId)) {
      db.exec('ROLLBACK');
      return { changes: 0, storedFiles: [] };
    }

    const storedFiles = (
      db
        .prepare(
          `SELECT up.stored_name FROM message_uploads mu
             JOIN uploads up ON up.id = mu.upload_id
            WHERE mu.message_id = ?`,
        )
        .all(id) as Array<{ stored_name: string }>
    ).map((row) => row.stored_name);
    if (storedFiles.length > 0) {
      // Deleting the uploads cascades the message_uploads rows. No stored file may
      // survive a message that is already gone from every product surface.
      db.prepare(
        'DELETE FROM uploads WHERE id IN (SELECT upload_id FROM message_uploads WHERE message_id = ?)',
      ).run(id);
    }
    db.prepare('DELETE FROM message_mentions WHERE message_id = ?').run(id);
    db.prepare('DELETE FROM notifications WHERE message_id = ?').run(id);
    db.prepare('DELETE FROM message_reads WHERE message_id = ?').run(id);
    const changes = Number(
      db
        .prepare('UPDATE messages SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
        .run(nowIso(), id).changes,
    );
    db.exec('COMMIT');
    return { changes, storedFiles };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** The filter the Prune Messages modal sends; every field is optional. */
export interface PruneCriteria {
  roomId: string;
  /** ISO instant; messages strictly after it, or at/after it when `inclusive`. */
  newest?: string | null;
  /** ISO instant; messages strictly before it, or at/before it when `inclusive`. */
  oldest?: string | null;
  inclusive?: boolean;
  /** Only messages authored by these user ids. Empty means everyone. */
  userIds?: string[];
  /** Remove attachments and keep message bodies instead of deleting messages. */
  filesOnly?: boolean;
}

export interface PruneCounts {
  messages: number;
  files: number;
  /** Distinct messages that carry at least one of the matched attachments. */
  messagesWithFiles: number;
}

export interface PruneOutcome {
  /** Messages deleted, or messages whose attachment was removed when `filesOnly`. */
  count: number;
  /** Attachment files removed. */
  files: number;
  /** Stored upload file names the caller must unlink after the transaction commits. */
  storedFiles: string[];
}

/** Build the one WHERE clause preview, prune and author counts share. */
function pruneWhere(criteria: PruneCriteria): { clause: string; params: string[] } {
  const clauses = ['m.room_id = ?', 'm.deleted_at IS NULL'];
  const params: string[] = [criteria.roomId];
  if (criteria.newest) {
    clauses.push(`m.created_at ${criteria.inclusive ? '>=' : '>'} ?`);
    params.push(criteria.newest);
  }
  if (criteria.oldest) {
    clauses.push(`m.created_at ${criteria.inclusive ? '<=' : '<'} ?`);
    params.push(criteria.oldest);
  }
  const userIds = [...new Set(criteria.userIds ?? [])];
  if (userIds.length > 0) {
    clauses.push(`m.user_id IN (${userIds.map(() => '?').join(',')})`);
    params.push(...userIds);
  }
  return { clause: clauses.join(' AND '), params };
}

/**
 * Count what a prune would touch without changing anything. `messages` is the size of the
 * delete; `files` is how many attachments those messages carry, and
 * `messagesWithFiles` is how many messages that is.
 */
export function previewPrune(db: DB, criteria: PruneCriteria): PruneCounts {
  const { clause, params } = pruneWhere(criteria);
  const messages = db
    .prepare(`SELECT COUNT(*) AS n FROM messages m WHERE ${clause}`)
    .get(...params) as { n: number | bigint };
  const files = db
    .prepare(
      `SELECT COUNT(*) AS files, COUNT(DISTINCT m.id) AS messagesWithFiles
         FROM messages m
         JOIN message_uploads mu ON mu.message_id = m.id
         JOIN uploads u ON u.id = mu.upload_id
        WHERE ${clause}`,
    )
    .get(...params) as { files: number | bigint; messagesWithFiles: number | bigint };
  return {
    messages: Number(messages.n),
    files: Number(files.files),
    messagesWithFiles: Number(files.messagesWithFiles),
  };
}

/**
 * Prune in one transaction. Messages are soft-deleted (history stays referenceable) but
 * their attachments are detached, the upload rows are removed, and the stored files are
 * returned for the caller to unlink once the commit is durable. `filesOnly` performs the
 * detach without the soft delete.
 */
export function pruneMessages(db: DB, criteria: PruneCriteria): PruneOutcome {
  const { clause, params } = pruneWhere(criteria);
  db.exec('BEGIN');
  try {
    // Temp tables keep this set-based: a room can match far more rows than SQLite's
    // bound-parameter limit, and the ids must survive until after the foreign keys are
    // cleared. The message set also drives the mention/notification cleanup below.
    db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS inumio_prune_messages (
        message_id TEXT PRIMARY KEY
      );
      CREATE TEMP TABLE IF NOT EXISTS inumio_prune_uploads (
        upload_id   TEXT PRIMARY KEY,
        message_id  TEXT NOT NULL,
        stored_name TEXT NOT NULL
      );
    `);
    db.exec('DELETE FROM inumio_prune_messages');
    db.exec('DELETE FROM inumio_prune_uploads');
    db.prepare(
      `INSERT INTO inumio_prune_messages (message_id)
       SELECT m.id FROM messages m WHERE ${clause}`,
    ).run(...params);
    db.prepare(
      `INSERT INTO inumio_prune_uploads (upload_id, message_id, stored_name)
       SELECT u.id, pm.message_id, u.stored_name
         FROM inumio_prune_messages pm
         JOIN message_uploads mu ON mu.message_id = pm.message_id
         JOIN uploads u ON u.id = mu.upload_id`,
    ).run();

    const storedFiles = (
      db.prepare('SELECT stored_name FROM inumio_prune_uploads').all() as Array<{
        stored_name: string;
      }>
    ).map((row) => row.stored_name);
    const files = storedFiles.length;
    const messagesWithFiles = Number(
      (
        db
          .prepare('SELECT COUNT(DISTINCT message_id) AS n FROM inumio_prune_uploads')
          .get() as { n: number | bigint }
      ).n,
    );

    if (files > 0) {
      // The upload rows cascade their message_uploads links away.
      db.prepare(
        'DELETE FROM uploads WHERE id IN (SELECT upload_id FROM inumio_prune_uploads)',
      ).run();
    }

    let count = messagesWithFiles;
    if (!criteria.filesOnly) {
      // A soft-deleted message is gone from every product surface, so its mentions and
      // notification deliveries must go too; otherwise they keep pointing at hidden content.
      db.prepare(
        'DELETE FROM message_mentions WHERE message_id IN (SELECT message_id FROM inumio_prune_messages)',
      ).run();
      db.prepare(
        'DELETE FROM notifications WHERE message_id IN (SELECT message_id FROM inumio_prune_messages)',
      ).run();
      db.prepare(
        'DELETE FROM message_reads WHERE message_id IN (SELECT message_id FROM inumio_prune_messages)',
      ).run();
      const changes = db
        .prepare(
          'UPDATE messages SET deleted_at = ? WHERE id IN (SELECT message_id FROM inumio_prune_messages)',
        )
        .run(nowIso());
      count = Number(changes.changes);
    }
    db.exec('DELETE FROM inumio_prune_messages');
    db.exec('DELETE FROM inumio_prune_uploads');
    db.exec('COMMIT');
    return { count, files, storedFiles };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Distinct message authors in a room, including tombstoned accounts: their messages stay
 * after deletion, so the person pruning can still filter to them by name.
 */
export function listPruneAuthors(db: DB, roomId: string): PruneAuthor[] {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_color, u.avatar_version,
              COUNT(m.id) AS count
         FROM messages m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ? AND m.deleted_at IS NULL
        GROUP BY u.id
        ORDER BY u.display_name COLLATE NOCASE ASC, u.username ASC`,
    )
    .all(roomId) as unknown as Array<{
    id: string;
    username: string;
    display_name: string;
    avatar_color: string;
    avatar_version: string | null;
    count: number | bigint;
  }>;
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarColor: row.avatar_color,
    avatarUrl: userAvatarUrl(row.id, row.avatar_version),
    count: Number(row.count),
  }));
}

/** Drop the attachment from a message, keeping its body text. */
export function detachMessageUpload(
  db: DB,
  id: string,
  userId: string,
  isAdmin = false,
): Message | undefined {
  const row = db
    .prepare('SELECT user_id FROM messages WHERE id = ? AND deleted_at IS NULL')
    .get(id) as { user_id: string } | undefined;
  if (!row || (!isAdmin && row.user_id !== userId)) return undefined;
  const hasAttachment = db
    .prepare('SELECT 1 FROM message_uploads WHERE message_id = ? LIMIT 1')
    .get(id);
  if (!hasAttachment) return undefined;
  db.exec('BEGIN');
  try {
    // Removing an attachment is not a text edit: the text and its (edited) marker stay as
    // they were, while the attachment rows disappear.
    db.prepare('DELETE FROM message_uploads WHERE message_id = ?').run(id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return getMessage(db, id);
}

export interface StoredUpload extends UploadInfo {
  storedName: string;
  userId: string;
}

function toUpload(row: {
  id: string;
  room_id: string;
  user_id: string;
  filename: string;
  mime: string;
  size: number | bigint;
  stored_name: string;
}): StoredUpload {
  return {
    id: row.id,
    roomId: row.room_id,
    userId: row.user_id,
    filename: row.filename,
    mime: row.mime,
    size: Number(row.size),
    storedName: row.stored_name,
    url: `/uploads/${row.id}`,
  };
}

export function createUpload(
  db: DB,
  input: {
    roomId: string;
    userId: string;
    filename: string;
    mime: string;
    size: number;
    storedName: string;
  },
): StoredUpload {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO uploads (id, room_id, user_id, filename, mime, size, stored_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.roomId,
    input.userId,
    input.filename,
    input.mime,
    input.size,
    input.storedName,
    nowIso(),
  );
  const row = db.prepare('SELECT * FROM uploads WHERE id = ?').get(id) as Parameters<typeof toUpload>[0];
  return toUpload(row);
}

export function getUpload(db: DB, id: string): StoredUpload | undefined {
  const row = db.prepare('SELECT * FROM uploads WHERE id = ?').get(id) as
    | Parameters<typeof toUpload>[0]
    | undefined;
  return row ? toUpload(row) : undefined;
}

export function getUploadForUser(db: DB, userId: string, id: string): StoredUpload | undefined {
  const row = db
    .prepare(
      `SELECT up.* FROM uploads up
         JOIN room_members m ON m.room_id = up.room_id AND m.user_id = ?
        WHERE up.id = ?`,
    )
    .get(userId, id) as Parameters<typeof toUpload>[0] | undefined;
  return row ? toUpload(row) : undefined;
}

export function isUploadAttached(db: DB, uploadId: string): boolean {
  return (
    db.prepare('SELECT 1 FROM message_uploads WHERE upload_id = ? LIMIT 1').get(uploadId) !== undefined
  );
}

interface RoomUploadRow {
  id: string;
  user_id: string;
  filename: string;
  mime: string;
  size: number | bigint;
  stored_name: string;
  created_at: string;
  message_id: string | null;
  username: string;
  display_name: string;
  role: Role;
  avatar_color: string;
  avatar_version: string | null;
}

export interface RoomUploadFile {
  id: string;
  userId: string;
  filename: string;
  mime: string;
  size: number;
  storedName: string;
  createdAt: string;
  /** The message that carries the attachment, or null for an abandoned upload. */
  messageId: string | null;
  author: PublicUser;
}

const ROOM_UPLOAD_SELECT = `
  SELECT up.id, up.user_id, up.filename, up.mime, up.size, up.stored_name, up.created_at,
         m.id AS message_id,
         u.username, u.display_name, u.role, u.avatar_color, u.avatar_version
    FROM uploads up
    JOIN users u ON u.id = up.user_id
    LEFT JOIN message_uploads mu ON mu.upload_id = up.id
    LEFT JOIN messages m ON m.id = mu.message_id AND m.deleted_at IS NULL`;

function toRoomUpload(row: RoomUploadRow): RoomUploadFile {
  return {
    id: row.id,
    userId: row.user_id,
    filename: row.filename,
    mime: row.mime,
    size: Number(row.size),
    storedName: row.stored_name,
    createdAt: row.created_at,
    messageId: row.message_id,
    author: toPublicUser({
      id: row.user_id,
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      avatar_color: row.avatar_color,
      avatar_version: row.avatar_version,
    }),
  };
}

/** Every file in a room, including uploads that were never posted, newest first. */
export function listRoomUploads(db: DB, roomId: string): RoomUploadFile[] {
  const rows = db
    .prepare(`${ROOM_UPLOAD_SELECT} WHERE up.room_id = ? ORDER BY up.created_at DESC, up.id DESC`)
    .all(roomId) as unknown as RoomUploadRow[];
  return rows.map(toRoomUpload);
}

/**
 * Remove unattached upload rows older than the cutoff and return their stored file names
 * for the caller to unlink. Attached uploads are never touched, regardless of age.
 */
export function deleteExpiredPendingUploads(db: DB, cutoffIso: string): string[] {
  const rows = db
    .prepare(
      `SELECT up.id, up.stored_name AS storedName
         FROM uploads up
        WHERE up.created_at <= ?
          AND NOT EXISTS (SELECT 1 FROM message_uploads mu WHERE mu.upload_id = up.id)`,
    )
    .all(cutoffIso) as Array<{ id: string; storedName: string }>;
  if (rows.length === 0) return [];
  const placeholders = rows.map(() => '?').join(',');
  db.prepare(`DELETE FROM uploads WHERE id IN (${placeholders})`).run(...rows.map((row) => row.id));
  return rows.map((row) => row.storedName);
}

/** Resolve a batch of ids inside one room; ids from another room are never returned. */
export function getRoomUploads(db: DB, roomId: string, ids: string[]): RoomUploadFile[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`${ROOM_UPLOAD_SELECT} WHERE up.room_id = ? AND up.id IN (${placeholders})`)
    .all(roomId, ...ids) as unknown as RoomUploadRow[];
  return rows.map(toRoomUpload);
}

export interface DeletedRoomUpload {
  id: string;
  storedName: string;
  /** Set when the file was attached to a message that must be re-broadcast. */
  messageId: string | null;
}

/**
 * Delete a batch of files from one room. Attachments are detached first so the foreign key
 * is clear, the message text is left alone (matching "Remove image" and files-only prune),
 * and the upload rows go in the same transaction. The caller unlinks the stored files after
 * the commit and broadcasts the affected messages.
 */
export function deleteRoomUploads(
  db: DB,
  roomId: string,
  ids: string[],
): DeletedRoomUpload[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  db.exec('BEGIN');
  try {
    const rows = db
      .prepare(
        `SELECT up.id, up.stored_name AS storedName, m.id AS messageId
           FROM uploads up
           LEFT JOIN message_uploads mu ON mu.upload_id = up.id
           LEFT JOIN messages m ON m.id = mu.message_id
          WHERE up.room_id = ? AND up.id IN (${placeholders})`,
      )
      .all(roomId, ...ids) as unknown as DeletedRoomUpload[];
    // Deleting files leaves the message text and its edited marker untouched. The caller
    // still re-broadcasts each affected message so its attachment list updates.
    db.prepare(`DELETE FROM uploads WHERE room_id = ? AND id IN (${placeholders})`).run(
      roomId,
      ...ids,
    );
    db.exec('COMMIT');
    return rows;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function searchMessages(
  db: DB,
  userId: string,
  query: string,
  limit = 50,
): SearchHit[] {
  const rows = db
    .prepare(
      `SELECT m.id, m.room_id AS roomId, m.body, m.alias, m.avatar_url AS avatarUrl, m.created_at AS createdAt, m.edited_at AS editedAt,
              u.id AS authorId, u.username, u.display_name AS authorDisplayName, u.role, u.avatar_color AS avatarColor,
              u.avatar_version AS authorAvatarVersion,
              r.name AS roomName, r.display_name AS roomDisplayName, r.kind AS roomKind
         FROM messages m
         JOIN users u ON u.id = m.user_id
         JOIN rooms r ON r.id = m.room_id
         JOIN room_members mem ON mem.room_id = m.room_id AND mem.user_id = ?
        WHERE m.deleted_at IS NULL AND instr(lower(m.body), lower(?)) > 0
        ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
    )
    .all(userId, query, limit) as unknown as MessageRow[];
  const messages = hydrateMessages(db, rows.map(toMessage));
  return messages.map((message, index) => {
    const row = rows[index]!;
    return {
      message,
      room: {
        id: row.roomId,
        name: row.roomName ?? '',
        displayName: row.roomDisplayName ?? '',
        kind: row.roomKind ?? 'channel',
      },
    };
  });
}

export function countMessages(db: DB, roomId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?').get(roomId) as {
    n: number;
  };
  return row.n;
}
