-- 007 — per-message bot avatar override for the Bot identity setting.

ALTER TABLE messages ADD COLUMN avatar_url TEXT;
