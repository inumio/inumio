-- 009 — user account state and presence.
--
-- `manual_status` is the person's explicit choice from My Account. `online` is the
-- automatic state: it becomes away after five idle minutes and offline when no socket
-- is connected. `last_active_at` is a diagnostic/audit timestamp, not the live clock;
-- the presence service keeps the authoritative in-memory activity time.

ALTER TABLE users ADD COLUMN status_text TEXT;
ALTER TABLE users ADD COLUMN manual_status TEXT NOT NULL DEFAULT 'online'
  CHECK (manual_status IN ('online', 'away', 'offline'));
ALTER TABLE users ADD COLUMN last_active_at TEXT;
