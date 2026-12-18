-- 024 — deleting an account releases its username for reuse.
--
-- A users row stays as the authorship tombstone, so its username also stays on the row
-- and in message history. Uniqueness now covers only live accounts: a new account may
-- claim the released name with a fresh id, while the old tombstone keeps its own history.
-- The same rule applies to registrations: pending and declined requests still reserve a
-- name until decided or explicitly released, but an approved record only follows its
-- account and no longer reserves the name after that account is deleted.
--
-- SQLite cannot drop a UNIQUE constraint in place, so both tables are rebuilt. The
-- migration runner disables foreign-key enforcement around the transaction, checks
-- integrity before commit and restores the connection setting afterwards.

CREATE TABLE users_new (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  username_lower TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  avatar_color  TEXT NOT NULL DEFAULT '#1D74F5',
  created_at    TEXT NOT NULL,
  status_text   TEXT,
  manual_status TEXT NOT NULL DEFAULT 'online'
    CHECK (manual_status IN ('online', 'away', 'offline')),
  last_active_at TEXT,
  avatar_file   TEXT,
  avatar_mime   TEXT,
  avatar_version TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0
    CHECK (must_change_password IN (0, 1)),
  password_changed_at TEXT,
  deleted_at    TEXT,
  email         TEXT,
  is_bot        INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1))
);

INSERT INTO users_new (
  id, username, username_lower, display_name, password_hash, role, avatar_color,
  created_at, status_text, manual_status, last_active_at, avatar_file, avatar_mime,
  avatar_version, must_change_password, password_changed_at, deleted_at, email, is_bot
)
SELECT
  id, username, username_lower, display_name, password_hash, role, avatar_color,
  created_at, status_text, manual_status, last_active_at, avatar_file, avatar_mime,
  avatar_version, must_change_password, password_changed_at, deleted_at, email, is_bot
FROM users;

DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

CREATE INDEX users_deleted_at ON users(deleted_at);
CREATE UNIQUE INDEX users_live_username ON users(username_lower) WHERE deleted_at IS NULL;

CREATE TABLE registrations_new (
  id              TEXT PRIMARY KEY,
  username        TEXT NOT NULL,
  username_lower  TEXT NOT NULL,
  display_name    TEXT NOT NULL,
  email           TEXT,
  password_hash   TEXT,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined')),
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  decided_by      TEXT REFERENCES users(id),
  user_id         TEXT REFERENCES users(id),
  CHECK (
    (status = 'pending' AND password_hash IS NOT NULL)
    OR (status <> 'pending' AND password_hash IS NULL)
  ),
  CHECK (
    (status = 'approved' AND user_id IS NOT NULL)
    OR (status <> 'approved' AND user_id IS NULL)
  )
);

INSERT INTO registrations_new (
  id, username, username_lower, display_name, email, password_hash, status,
  created_at, decided_at, decided_by, user_id
)
SELECT
  id, username, username_lower, display_name, email, password_hash, status,
  created_at, decided_at, decided_by, user_id
FROM registrations;

DROP TABLE registrations;
ALTER TABLE registrations_new RENAME TO registrations;

CREATE INDEX registrations_status_created ON registrations(status, created_at);
CREATE INDEX registrations_created ON registrations(created_at);
CREATE UNIQUE INDEX registrations_reserved_username
  ON registrations(username_lower) WHERE status IN ('pending', 'declined');
