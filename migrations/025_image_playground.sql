-- 025 — private image previews and saved gallery entries.
--
-- A generated image starts as an unsaved preview with an expiry. Saving the row sets
-- saved_at and clears expires_at; the file itself stays in place. This keeps image
-- generation independent of rooms, messages and uploads, and lets ownership checks be
-- made against the image row rather than a guessed file name.

CREATE TABLE image_playground_images (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prompt             TEXT NOT NULL,
  seed               INTEGER NOT NULL CHECK (seed BETWEEN 0 AND 2147483647),
  stored_name        TEXT NOT NULL UNIQUE,
  filename           TEXT NOT NULL,
  mime               TEXT NOT NULL,
  file_size          INTEGER NOT NULL CHECK (file_size > 0),
  width              INTEGER NOT NULL CHECK (width > 0),
  height             INTEGER NOT NULL CHECK (height > 0),
  workflow_name      TEXT NOT NULL,
  workflow_label     TEXT NOT NULL,
  model_name         TEXT NOT NULL,
  generation_settings TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  saved_at           TEXT,
  expires_at         TEXT,
  CHECK (
    (saved_at IS NULL AND expires_at IS NOT NULL) OR
    (saved_at IS NOT NULL AND expires_at IS NULL)
  )
);

CREATE INDEX image_playground_user_saved
  ON image_playground_images(user_id, saved_at);
CREATE INDEX image_playground_user_expiry
  ON image_playground_images(user_id, expires_at);
