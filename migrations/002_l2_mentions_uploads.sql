-- 002 — L2: mentions, uploads, and a single attachment per message.

CREATE TABLE uploads (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id),
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL CHECK (size > 0),
  stored_name TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL
);

CREATE INDEX uploads_room ON uploads(room_id);
CREATE INDEX uploads_user ON uploads(user_id);

ALTER TABLE messages ADD COLUMN upload_id TEXT REFERENCES uploads(id);

CREATE TABLE message_mentions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX message_mentions_user ON message_mentions(user_id);
