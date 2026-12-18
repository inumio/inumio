import crypto from 'node:crypto';
import type { DB } from './db.js';
import type { Realtime } from './ws.js';
import type {
  Message,
  NotificationPayload,
  NotificationReason,
  NotificationRecord,
  NotificationSettings,
  Room,
  RoomNotificationLevel,
  RoomNotificationSetting,
} from '../shared/types.js';
import { DEFAULT_SOUND, isSoundChoice } from '../shared/sounds.js';
import { nowIso } from './store.js';

/**
 * Desktop notifications.
 *
 * The server owns *eligibility*: which of a message's recipients should be told about it,
 * and why. The browser owns *presentation*: whether to actually raise an OS notification and
 * play a sound, which depends on the browser permission and on whether the person is already
 * looking at that room. Splitting eligibility from presentation keeps the rule testable
 * without a browser.
 *
 * Inumio has no threads and no `@all`/`@here`, so the eligibility rule is:
 *
 *   1. never the author, never a non-member;
 *   2. an explicit per-room `mute` silences the room, direct messages included;
 *   3. otherwise a direct message always notifies;
 *   4. otherwise a mention notifies;
 *   5. otherwise the resolved account or room level of `all` notifies.
 *
 * `desktop_enabled` is deliberately **not** part of this rule. It is a presentation switch:
 * the server still records and sends, so the log stays complete for `GET /api/notifications`,
 * and the client decides whether to raise an OS notification.
 */

/** Rows kept per person. Older rows are pruned on the next insert. */
const RETAINED_PER_USER = 200;
/** Rows `GET /api/notifications` returns as `recent` by default. */
export const RECENT_LIMIT = 50;
/** Longest excerpt carried in a notification frame. */
const EXCERPT_LIMIT = 200;

const ALERT_LEVELS = new Set(['all', 'mentions', 'none']);
const ROOM_LEVELS = new Set<RoomNotificationLevel>(['default', 'all', 'mentions', 'mute']);

export type EffectiveAlertLevel = 'all' | 'mentions' | 'none';

function defaults(): NotificationSettings {
  return { desktopEnabled: true, alertLevel: 'all', sound: DEFAULT_SOUND, volume: 80 };
}

interface SettingsRow {
  user_id: string;
  desktop_enabled: number;
  alert_level: string;
  sound: string;
  volume: number;
}

function toSettings(row: SettingsRow | undefined): NotificationSettings {
  if (!row) return defaults();
  const fallback = defaults();
  return {
    desktopEnabled: row.desktop_enabled === 1,
    alertLevel: ALERT_LEVELS.has(row.alert_level)
      ? (row.alert_level as EffectiveAlertLevel)
      : fallback.alertLevel,
    sound: isSoundChoice(row.sound) ? row.sound : fallback.sound,
    volume:
      Number.isFinite(row.volume) && row.volume >= 0 && row.volume <= 100
        ? Math.trunc(row.volume)
        : fallback.volume,
  };
}

/** The account's notification settings, or the defaults when it has never saved any. */
export function getNotificationSettings(db: DB, userId: string): NotificationSettings {
  const row = db
    .prepare('SELECT user_id, desktop_enabled, alert_level, sound, volume FROM user_notification_settings WHERE user_id = ?')
    .get(userId) as SettingsRow | undefined;
  return toSettings(row);
}

export interface NotificationSave {
  settings?: NotificationSettings;
  errors: string[];
}

/**
 * Validate and persist one account's notification settings. Fields left `undefined` keep
 * their current value. Errors are collected rather than thrown, as in chat-media.ts.
 */
export function saveNotificationSettings(
  db: DB,
  userId: string,
  input: Record<string, unknown>,
  actorId: string,
  at = nowIso(),
): NotificationSave {
  const current = getNotificationSettings(db, userId);
  const errors: string[] = [];

  let desktopEnabled = current.desktopEnabled;
  if (input.desktopEnabled !== undefined) {
    if (typeof input.desktopEnabled !== 'boolean') {
      errors.push('desktopEnabled must be a boolean');
    } else {
      desktopEnabled = input.desktopEnabled;
    }
  }

  let alertLevel = current.alertLevel;
  if (input.alertLevel !== undefined) {
    if (typeof input.alertLevel !== 'string' || !ALERT_LEVELS.has(input.alertLevel)) {
      errors.push('alertLevel must be one of all, mentions, none');
    } else {
      alertLevel = input.alertLevel as EffectiveAlertLevel;
    }
  }

  let sound = current.sound;
  if (input.sound !== undefined) {
    if (!isSoundChoice(input.sound)) {
      errors.push('sound must be one of the catalogued sounds, or none');
    } else {
      sound = input.sound;
    }
  }

  let volume = current.volume;
  if (input.volume !== undefined) {
    const value =
      typeof input.volume === 'number' ? input.volume : Number(input.volume);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > 100) {
      errors.push('volume must be a whole number between 0 and 100');
    } else {
      volume = value;
    }
  }

  if (errors.length > 0) return { errors };

  const settings: NotificationSettings = { desktopEnabled, alertLevel, sound, volume };
  db.prepare(
    `INSERT INTO user_notification_settings
       (user_id, desktop_enabled, alert_level, sound, volume, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       desktop_enabled = excluded.desktop_enabled,
       alert_level = excluded.alert_level,
       sound = excluded.sound,
       volume = excluded.volume,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).run(
    userId,
    desktopEnabled ? 1 : 0,
    alertLevel,
    sound,
    volume,
    at,
    actorId,
  );
  return { settings, errors: [] };
}

/** Resolve a per-room override against the account level. */
export function effectiveAlertLevel(
  roomLevel: RoomNotificationLevel,
  accountLevel: EffectiveAlertLevel,
): EffectiveAlertLevel {
  if (roomLevel === 'all' || roomLevel === 'mentions') return roomLevel;
  if (roomLevel === 'mute') return 'none';
  return accountLevel;
}

interface RoomLevelRow {
  room_id: string;
  display_name: string;
  kind: 'channel' | 'dm';
  notification_level: string;
  alert_level: string | null;
}

/** Every room the person is in, with the level they chose and the level that applies. */
export function listRoomNotificationSettings(db: DB, userId: string): RoomNotificationSetting[] {
  const rows = db
    .prepare(
      `SELECT m.room_id, r.display_name, r.kind, m.notification_level, s.alert_level
         FROM room_members m
         JOIN rooms r ON r.id = m.room_id
         LEFT JOIN user_notification_settings s ON s.user_id = m.user_id
        WHERE m.user_id = ?
        ORDER BY r.kind ASC, r.display_name ASC`,
    )
    .all(userId) as unknown as RoomLevelRow[];
  const account = getNotificationSettings(db, userId);
  return rows.map((row) => ({
    roomId: row.room_id,
    displayName: row.display_name,
    kind: row.kind,
    level: ROOM_LEVELS.has(row.notification_level as RoomNotificationLevel)
      ? (row.notification_level as RoomNotificationLevel)
      : 'default',
    effective: effectiveAlertLevel(
      ROOM_LEVELS.has(row.notification_level as RoomNotificationLevel)
        ? (row.notification_level as RoomNotificationLevel)
        : 'default',
      account.alertLevel,
    ),
  }));
}

/** Set one room's override. Returns false when the caller is not a member. */
export function setRoomNotificationLevel(
  db: DB,
  roomId: string,
  userId: string,
  level: unknown,
): { level?: RoomNotificationLevel; errors: string[] } {
  if (typeof level !== 'string' || !ROOM_LEVELS.has(level as RoomNotificationLevel)) {
    return { errors: ['level must be one of default, all, mentions, mute'] };
  }
  const changes = Number(
    db
      .prepare('UPDATE room_members SET notification_level = ? WHERE room_id = ? AND user_id = ?')
      .run(level, roomId, userId).changes,
  );
  if (changes === 0) return { errors: ['room not found'] };
  return { level: level as RoomNotificationLevel, errors: [] };
}

/** Collapse whitespace and cap the length, for a one-line notification body. */
export function excerptOf(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_LIMIT ? `${flat.slice(0, EXCERPT_LIMIT - 1)}…` : flat;
}

interface RecipientRow {
  user_id: string;
  notification_level: string;
  alert_level: string | null;
  desktop_enabled: number | null;
  mentioned: number;
}

/**
 * Who should be told about this message, and why. Pure over the database: no writes, so it
 * is directly testable.
 */
export function decideMessageNotification(
  db: DB,
  room: Pick<Room, 'id' | 'kind'>,
  message: Pick<Message, 'id' | 'body'>,
  authorId: string,
): Array<{ userId: string; reason: NotificationReason }> {
  const rows = db
    .prepare(
      `SELECT m.user_id,
              m.notification_level,
              s.alert_level,
              s.desktop_enabled,
              (SELECT COUNT(*) FROM message_mentions mm
                WHERE mm.message_id = ? AND mm.user_id = m.user_id) AS mentioned
         FROM room_members m
         JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
         LEFT JOIN user_notification_settings s ON s.user_id = m.user_id
        WHERE m.room_id = ?`,
    )
    .all(message.id, room.id) as unknown as RecipientRow[];

  const out: Array<{ userId: string; reason: NotificationReason }> = [];
  for (const row of rows) {
    if (row.user_id === authorId) continue;
    const roomLevel: RoomNotificationLevel = ROOM_LEVELS.has(
      row.notification_level as RoomNotificationLevel,
    )
      ? (row.notification_level as RoomNotificationLevel)
      : 'default';
    // An explicit per-room mute wins over everything, direct messages included.
    if (roomLevel === 'mute') continue;
    if (room.kind === 'dm') {
      out.push({ userId: row.user_id, reason: 'dm' });
      continue;
    }
    const accountLevel: EffectiveAlertLevel =
      row.alert_level && ALERT_LEVELS.has(row.alert_level)
        ? (row.alert_level as EffectiveAlertLevel)
        : 'all';
    const level = effectiveAlertLevel(roomLevel, accountLevel);
    if (level === 'none') continue;
    if (row.mentioned > 0) {
      out.push({ userId: row.user_id, reason: 'mention' });
      continue;
    }
    if (level === 'all') out.push({ userId: row.user_id, reason: 'all' });
  }
  return out;
}

interface NotificationRow {
  id: string;
  room_id: string;
  display_name: string;
  kind: 'channel' | 'dm';
  message_id: string;
  author_name: string;
  body: string;
  reason: NotificationReason;
  created_at: string;
  read_at: string | null;
}

const NOTIFICATION_SELECT = `
  SELECT n.id, n.room_id, r.display_name, r.kind, n.message_id,
         u.display_name AS author_name, m.body, n.reason, n.created_at, n.read_at
    FROM notifications n
    JOIN rooms r ON r.id = n.room_id
    JOIN messages m ON m.id = n.message_id
    JOIN users u ON u.id = m.user_id`;

function toRecord(row: NotificationRow): NotificationRecord {
  return {
    id: row.id,
    roomId: row.room_id,
    roomName: row.display_name,
    roomKind: row.kind,
    messageId: row.message_id,
    authorName: row.author_name,
    excerpt: excerptOf(row.body),
    reason: row.reason,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

/** The newest notifications for one person, newest first. */
export function listRecentNotifications(db: DB, userId: string, limit = RECENT_LIMIT): NotificationRecord[] {
  const rows = db
    .prepare(`${NOTIFICATION_SELECT} WHERE n.user_id = ? ORDER BY n.created_at DESC, n.rowid DESC LIMIT ?`)
    .all(userId, limit) as unknown as NotificationRow[];
  return rows.map(toRecord);
}

export function countUnreadNotifications(db: DB, userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
    .get(userId) as { n: number } | undefined;
  return row?.n ?? 0;
}

/** Mark specific notifications read, or all of them when `ids` is empty. */
export function markNotificationsRead(db: DB, userId: string, ids: string[] = [], at = nowIso()): number {
  if (ids.length === 0) {
    return Number(
      db
        .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
        .run(at, userId).changes,
    );
  }
  const placeholders = ids.map(() => '?').join(', ');
  return Number(
    db
      .prepare(
        `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL
           AND id IN (${placeholders})`,
      )
      .run(at, userId, ...ids).changes,
  );
}

/** Opening a room clears its notifications, exactly like clearing its unread count. */
export function markRoomNotificationsRead(db: DB, roomId: string, userId: string, at = nowIso()): number {
  return Number(
    db
      .prepare('UPDATE notifications SET read_at = ? WHERE room_id = ? AND user_id = ? AND read_at IS NULL')
      .run(at, roomId, userId).changes,
  );
}

export interface DispatchResult {
  /** Notification rows written, in recipient order. */
  records: NotificationRecord[];
}

/**
 * Decide, record and deliver notifications for one newly inserted message. Called from the
 * message route and from the AI reply callback. Delivery is per recipient, so a sender's own
 * sockets never see a `notification` frame.
 */
export function dispatchMessageNotifications(
  db: DB,
  realtime: Realtime,
  room: Room,
  message: Message,
): DispatchResult {
  // Attention is account-wide: one focused tab viewing this room silences every socket
  // of that account, including background tabs and older windows. The recipient is not
  // merely quieter — no notification row, frame or sound is produced for them.
  const recipients = decideMessageNotification(db, room, message, message.author.id).filter(
    (recipient) => !realtime.isViewingRoom(recipient.userId, room.id),
  );
  if (recipients.length === 0) return { records: [] };

  const at = nowIso();
  const excerpt = excerptOf(message.body);
  const authorName = message.author.displayName;
  const insert = db.prepare(
    'INSERT INTO notifications (id, user_id, room_id, message_id, reason, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
  );
  const prune = db.prepare(
    `DELETE FROM notifications
      WHERE user_id = ?
        AND id NOT IN (
          SELECT id FROM notifications WHERE user_id = ?
          ORDER BY created_at DESC, rowid DESC LIMIT ?
        )`,
  );

  const records: NotificationRecord[] = [];
  const userIds: string[] = [];
  db.exec('BEGIN');
  try {
    for (const recipient of recipients) {
      const id = crypto.randomUUID();
      insert.run(id, recipient.userId, room.id, message.id, recipient.reason, at);
      prune.run(recipient.userId, recipient.userId, RETAINED_PER_USER);
      records.push({
        id,
        roomId: room.id,
        roomName: room.displayName,
        roomKind: room.kind,
        messageId: message.id,
        authorName,
        excerpt,
        reason: recipient.reason,
        createdAt: at,
        readAt: null,
      });
      userIds.push(recipient.userId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  // Delivery is per recipient, so a sender's own sockets never see the frame.
  records.forEach((record, index) => {
    const payload: NotificationPayload = {
      id: record.id,
      roomId: record.roomId,
      roomName: record.roomName,
      roomKind: record.roomKind,
      messageId: record.messageId,
      authorName: record.authorName,
      excerpt: record.excerpt,
      reason: record.reason,
      createdAt: record.createdAt,
    };
    realtime.broadcastToUser(userIds[index] as string, { type: 'notification', notification: payload });
  });
  return { records };
}