-- 013 — desktop notifications.
--
-- Three pieces. `user_notification_settings` is the per-account preference row the
-- Notifications modal edits; it is absent until the person first saves, and every read
-- falls back to the defaults spelled out below. `room_members.notification_level` is the
-- per-room override: 'default' defers to the account level, 'mute' silences the room.
-- `notifications` is the bounded delivery log behind the bell and recent list; it is pruned
-- to the newest 200 rows per person on every insert so it cannot grow without bound.
--
-- `sound` deliberately carries no CHECK constraint. The catalog lives in
-- src/shared/sounds.ts and is validated in application code, so replacing or adding a sound
-- is a data change rather than a migration.

CREATE TABLE user_notification_settings (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  desktop_enabled INTEGER NOT NULL DEFAULT 1 CHECK (desktop_enabled IN (0, 1)),
  alert_level     TEXT    NOT NULL DEFAULT 'all'
                    CHECK (alert_level IN ('all', 'mentions', 'none')),
  sound           TEXT    NOT NULL DEFAULT 'beep',
  volume          INTEGER NOT NULL DEFAULT 80 CHECK (volume BETWEEN 0 AND 100),
  updated_at      TEXT    NOT NULL,
  updated_by      TEXT REFERENCES users(id)
);

ALTER TABLE room_members ADD COLUMN notification_level TEXT NOT NULL DEFAULT 'default'
  CHECK (notification_level IN ('default', 'all', 'mentions', 'mute'));

CREATE TABLE notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id    TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL CHECK (reason IN ('dm', 'mention', 'all')),
  created_at TEXT NOT NULL,
  read_at    TEXT
);

CREATE INDEX notifications_user ON notifications(user_id, created_at DESC);