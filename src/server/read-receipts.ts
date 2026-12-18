import type { DB } from './db.js';
import { aiBotId } from './bot-identity.js';

/**
 * Setting key for the per-user detailed read-receipt list. The check itself is always on;
 * only this detailed list is configurable. The default is on.
 */
export const DETAILED_SETTING_KEY = 'inumio.detailedReadReceipts';

export function isAutomationUserId(db: DB, userId: string): boolean {
  return aiBotId(db) === userId;
}

export function detailedReadReceiptsEnabled(db: DB): boolean {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(DETAILED_SETTING_KEY) as
    | { value: string }
    | undefined;
  if (!row) return true;
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (typeof parsed === 'boolean') return parsed;
  } catch {
    // Fall through to the plain-text form used by older rows.
  }
  return row.value !== 'false';
}

export function saveDetailedReadReceipts(
  db: DB,
  enabled: boolean,
  userId: string,
  at = new Date().toISOString(),
): void {
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ).run(DETAILED_SETTING_KEY, JSON.stringify(enabled), at, userId);
}

/**
 * The room's read point is the minimum last-seen over its current human members. A
 * member with no marker (or no human members at all) holds the point at null, so nothing
 * is fully read. Automation (the AI bot) is deliberately excluded per decision D2.
 */
export function roomReadPoint(db: DB, roomId: string): string | null {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total, COUNT(m.last_read_at) AS seen, MIN(m.last_read_at) AS point
         FROM room_members m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ?
          AND u.deleted_at IS NULL
          AND u.id <> ?`,
    )
    .get(roomId, aiBotId(db) ?? '') as {
    total: number | bigint;
    seen: number | bigint;
    point: string | null;
  };
  if (Number(row.total) === 0) return null;
  if (Number(row.seen) < Number(row.total)) return null;
  return row.point;
}

export function readByEveryoneAt(point: string | null, createdAt: string): boolean {
  return point !== null && point >= createdAt;
}

export function roomMemberReadAt(db: DB, roomId: string, userId: string): string | null {
  const row = db
    .prepare('SELECT last_read_at FROM room_members WHERE room_id = ? AND user_id = ?')
    .get(roomId, userId) as { last_read_at: string | null } | undefined;
  return row?.last_read_at ?? null;
}

export function recordSenderReceipt(
  db: DB,
  input: { messageId: string; roomId: string; userId: string; readAt: string },
): boolean {
  if (!detailedReadReceiptsEnabled(db) || isAutomationUserId(db, input.userId)) return false;
  const result = db
    .prepare(
      'INSERT OR IGNORE INTO message_reads (message_id, user_id, room_id, read_at) VALUES (?, ?, ?, ?)',
    )
    .run(input.messageId, input.userId, input.roomId, input.readAt);
  return Number(result.changes) > 0;
}

/**
 * Store one row per message a human read between their previous marker and the new one.
 * `fromExclusive === null` means the account had never read this room. Automation is
 * excluded; the sender's own row was stored at send and INSERT OR IGNORE deduplicates it.
 */
export function recordReadReceipts(
  db: DB,
  input: {
    roomId: string;
    userId: string;
    fromExclusive: string | null;
    toInclusive: string;
    readAt: string;
  },
): number {
  if (!detailedReadReceiptsEnabled(db) || isAutomationUserId(db, input.userId)) return 0;
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO message_reads (message_id, user_id, room_id, read_at)
       SELECT m.id, ?, m.room_id, ?
         FROM messages m
        WHERE m.room_id = ?
          AND m.deleted_at IS NULL
          AND m.created_at > ?
          AND m.created_at <= ?`,
    )
    .run(
      input.userId,
      input.readAt,
      input.roomId,
      input.fromExclusive ?? '',
      input.toInclusive,
    );
  return Number(result.changes);
}
