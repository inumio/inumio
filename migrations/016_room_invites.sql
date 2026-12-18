-- 016 — room invite links.
--
-- The Members modal can hand out a link that lets a signed-in workspace member join a
-- channel. Only the SHA-256 of the token is stored, like sessions and recovery codes; the
-- URL itself is returned once when the link is created. Links expire and may be revoked
-- without deleting the row. Deleting a room removes its links.

CREATE TABLE room_invites (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  created_by  TEXT NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT
);

CREATE INDEX room_invites_room ON room_invites(room_id);
CREATE INDEX room_invites_expiry ON room_invites(expires_at);
