-- 001 — founding schema: users, rooms, memberships, messages, sessions.
-- Applied once at boot by src/server/db.ts. Never edit a migration after it has
-- been applied anywhere; add the next numbered file instead.

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  avatar_color  TEXT NOT NULL DEFAULT '#1D74F5',
  created_at    TEXT NOT NULL
);

CREATE TABLE rooms (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  name_lower    TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'channel' CHECK (kind IN ('channel', 'dm')),
  topic         TEXT,
  created_by    TEXT NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL
);

CREATE TABLE room_members (
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at     TEXT NOT NULL,
  last_read_at  TEXT,
  is_favorite   INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
  PRIMARY KEY (room_id, user_id)
);

CREATE INDEX room_members_user ON room_members(user_id);

CREATE TABLE messages (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id),
  body          TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
  created_at    TEXT NOT NULL,
  edited_at     TEXT,
  deleted_at    TEXT
);

CREATE INDEX messages_room_created ON messages(room_id, created_at, id);

CREATE TABLE sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  user_agent    TEXT
);

CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);
