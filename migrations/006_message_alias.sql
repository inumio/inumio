-- 006 — per-message display alias for the bot identity settings.

ALTER TABLE messages ADD COLUMN alias TEXT;
