-- 014 — custom emoji.
--
-- The administrator's library: one row per uploaded image, plus a normalised alias table so
-- "the same shortcode cannot mean two images" is a database fact rather than a convention.
-- The primary name is also unique; an alias may not collide with another emoji's primary
-- name either, which the store checks in one transaction.
--
-- The file is stored byte-for-byte under uploads/custom-emoji/. `animated` is display
-- metadata only (a GIF/WebP with more than one frame); it never changes the bytes. The
-- served URL carries `updated_at` so a replacement busts the browser cache.

CREATE TABLE custom_emoji (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  name_lower  TEXT NOT NULL UNIQUE,
  file        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  extension   TEXT NOT NULL CHECK (extension IN ('png', 'jpg', 'webp', 'gif')),
  size        INTEGER NOT NULL,
  width       INTEGER,
  height      INTEGER,
  animated    INTEGER NOT NULL DEFAULT 0 CHECK (animated IN (0, 1)),
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE custom_emoji_alias (
  emoji_id    TEXT NOT NULL REFERENCES custom_emoji(id) ON DELETE CASCADE,
  alias_lower TEXT NOT NULL,
  PRIMARY KEY (emoji_id, alias_lower),
  UNIQUE (alias_lower)
);

CREATE INDEX custom_emoji_updated ON custom_emoji(updated_at DESC);
