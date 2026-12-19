-- 027 — durable votes on gallery images and the Popular sort.
--
-- A vote belongs to the image, not to one publication. One row per image and account
-- means a member has at most one active vote: changing it moves the same row, and
-- clearing it removes the row. Unpublishing or blocking a contribution keeps these rows,
-- so the private card keeps its statistics and a later re-share resumes the same tallies.
-- Deleting the image cascades its votes away.
--
-- The sort preference table was created with a CHECK that only allowed shuffle, newest
-- and oldest. SQLite cannot alter a CHECK in place, so rebuild the table with the wider
-- set while preserving every member's explicit choice.

CREATE TABLE community_gallery_votes (
  image_id   TEXT NOT NULL REFERENCES image_playground_images(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  value      INTEGER NOT NULL CHECK (value IN (-1, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (image_id, user_id)
);

CREATE INDEX community_gallery_votes_user
  ON community_gallery_votes(user_id);

CREATE TABLE community_gallery_preferences_new (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sort_mode  TEXT NOT NULL CHECK (sort_mode IN ('shuffle', 'newest', 'oldest', 'popular')),
  updated_at TEXT NOT NULL
);

INSERT INTO community_gallery_preferences_new (user_id, sort_mode, updated_at)
SELECT user_id, sort_mode, updated_at FROM community_gallery_preferences;

DROP TABLE community_gallery_preferences;

ALTER TABLE community_gallery_preferences_new RENAME TO community_gallery_preferences;
