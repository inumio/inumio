-- 011 — password lifecycle and self-service recovery.
--
-- Inumio has no email, SMS or other verified out-of-band identity, so an
-- administrator-chosen password and a set of one-time recovery codes are the only
-- recovery paths. `must_change_password` is set when an administrator resets a
-- password (or creates an account with a temporary one); the API refuses everything
-- except reading /api/me and changing the password until the user chooses their own.
--
-- Recovery codes are stored as SHA-256 hashes of a high-entropy random code. The
-- plaintext is returned exactly once, at generation time. A used code is burned and
-- cannot be replayed; the other codes stay valid. An administrator reset clears the
-- entire set. `password_changed_at` is audit/diagnostic data, not a login
-- credential.

ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0
  CHECK (must_change_password IN (0, 1));
ALTER TABLE users ADD COLUMN password_changed_at TEXT;

CREATE TABLE recovery_codes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  used_at    TEXT
);

CREATE INDEX recovery_codes_user ON recovery_codes(user_id);
CREATE INDEX recovery_codes_unused ON recovery_codes(user_id, used_at);
