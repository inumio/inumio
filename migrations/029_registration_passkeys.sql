-- 029 — optional passkeys created during public registration.
--
-- A public registration is only a pending request: no users row exists until an
-- administrator approves it. The WebAuthn credential therefore waits in
-- registration_passkeys, keyed by the pending registration, and moves into user_passkeys
-- in the approval transaction. Declining or releasing the request deletes the credential.
--
-- WebAuthn's user handle is fixed when the credential is created, before the account's
-- users.id exists. Store it with the credential so later assertions can be checked
-- against the handle the authenticator was actually given. Existing passkeys used the
-- account id as their handle, so backfill those rows.

ALTER TABLE user_passkeys ADD COLUMN user_handle TEXT;

UPDATE user_passkeys SET user_handle = user_id WHERE user_handle IS NULL;

CREATE TABLE registration_passkeys (
  registration_id TEXT PRIMARY KEY REFERENCES registrations(id) ON DELETE CASCADE,
  credential_id   TEXT NOT NULL UNIQUE,
  public_key      TEXT NOT NULL,
  algorithm       INTEGER NOT NULL,
  sign_count      INTEGER NOT NULL DEFAULT 0,
  name            TEXT NOT NULL,
  transports      TEXT NOT NULL DEFAULT '[]',
  aaguid          TEXT,
  user_handle     TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE INDEX registration_passkeys_credential ON registration_passkeys(credential_id);
