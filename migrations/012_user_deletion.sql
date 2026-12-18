-- 012 — account deletion as a tombstone.
--
-- Messages, uploads, rooms.created_by and the audit columns reference users(id), and chat
-- history must survive an account deletion. Deleting an account therefore scrubs the row
-- and marks it with `deleted_at` instead of removing it: the row remains the authorship
-- tombstone for the messages the person already wrote. Every query that exposes a live
-- account (login, directory, presence, membership, admin list, admin count) filters the
-- flag. A deleted username stays reserved, because the tombstone still names the author.
--
-- `display_name` is reset to `username` at deletion, so the message thumbnail falls back
-- to the house first-initial of the username once the custom avatar is cleared.

ALTER TABLE users ADD COLUMN deleted_at TEXT;

CREATE INDEX users_deleted_at ON users(deleted_at);
