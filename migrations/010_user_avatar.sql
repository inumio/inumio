-- 010 — custom user avatar.
--
-- The file itself lives under uploads/avatars/; these columns keep the stored name,
-- sniffed MIME and a random version for cache-busting. Clear resets all three.

ALTER TABLE users ADD COLUMN avatar_file TEXT;
ALTER TABLE users ADD COLUMN avatar_mime TEXT;
ALTER TABLE users ADD COLUMN avatar_version TEXT;
