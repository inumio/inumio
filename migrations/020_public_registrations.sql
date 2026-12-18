-- 020 — self-service registrations that wait for an administrator.
--
-- A registration is deliberately not a user row. Pending work must not appear in the
-- directory, presence, mentions, messages, sessions, recovery or any other query that
-- assumes a users row is a live account. Approval creates the member in one transaction.
-- Usernames are unique for the lifetime of a registration record, then become the users
-- row's normal unique username. Releasing a declined reservation deletes its record.
--
-- Credentials are only hashes. The submitted email is cleared from the registration on
-- a decision; approval copies it to users. Recovery hashes move to the account's normal
-- recovery table on approval and are deleted on decline.

ALTER TABLE users ADD COLUMN email TEXT;

CREATE TABLE registrations (
  id              TEXT PRIMARY KEY,
  username        TEXT NOT NULL,
  username_lower  TEXT NOT NULL UNIQUE,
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

CREATE INDEX registrations_status_created ON registrations(status, created_at);
CREATE INDEX registrations_created ON registrations(created_at);

CREATE TABLE registration_recovery_codes (
  registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  code_hash       TEXT NOT NULL UNIQUE,
  created_at      TEXT NOT NULL,
  PRIMARY KEY (registration_id, code_hash)
);
