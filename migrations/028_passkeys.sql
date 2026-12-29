-- 028 — optional passkey sign-in credentials.
--
-- A passkey belongs to one account and is independent of the password: the account
-- keeps its password hash and normal password sign-in, while each registered WebAuthn
-- credential can also open a session. The credential's public key is stored as a JWK
-- (never a private key) together with the signature counter used for clone detection.
--
-- Challenges are short-lived, single-use server-side rows. The browser only receives a
-- random flow id plus the challenge; verification consumes the row before checking the
-- response, so a replayed response cannot open a second session or register twice.

CREATE TABLE user_passkeys (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id  TEXT NOT NULL UNIQUE,
  public_key     TEXT NOT NULL,
  algorithm      INTEGER NOT NULL,
  sign_count     INTEGER NOT NULL DEFAULT 0,
  name           TEXT NOT NULL,
  transports     TEXT NOT NULL DEFAULT '[]',
  aaguid         TEXT,
  created_at     TEXT NOT NULL,
  last_used_at   TEXT
);

CREATE INDEX user_passkeys_user ON user_passkeys(user_id);
CREATE INDEX user_passkeys_last_used ON user_passkeys(last_used_at);

CREATE TABLE passkey_challenges (
  id             TEXT PRIMARY KEY,
  challenge      TEXT NOT NULL,
  type           TEXT NOT NULL CHECK (type IN ('registration', 'authentication')),
  user_id        TEXT REFERENCES users(id) ON DELETE CASCADE,
  username_lower TEXT,
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);

CREATE INDEX passkey_challenges_expiry ON passkey_challenges(expires_at);
CREATE INDEX passkey_challenges_user ON passkey_challenges(user_id);
