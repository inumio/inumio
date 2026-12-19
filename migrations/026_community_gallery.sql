-- 026 — the Community Gallery.
--
-- A contribution is a reference to a saved private image, never a copy. The owner is
-- derived from the image row, so a card cannot show a stale identity. `added_seq` is an
-- internal monotonic publication sequence: a listing snapshot hands the viewer a marker
-- (the highest published sequence it rendered) so an item arriving during the load stays
-- unread. Owner removal keeps the row as unpublished and a later share republishes the
-- same contribution with a new date; administrator removal turns it into a persistent
-- block. Deleting the private image cascades through the contribution.

CREATE TABLE community_gallery_items (
  id             TEXT PRIMARY KEY,
  image_id       TEXT NOT NULL UNIQUE REFERENCES image_playground_images(id) ON DELETE CASCADE,
  state          TEXT NOT NULL CHECK (state IN ('published', 'unpublished', 'blocked')),
  added_at       TEXT NOT NULL,
  added_seq      INTEGER NOT NULL,
  unpublished_at TEXT,
  blocked_at     TEXT,
  blocked_by     TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX community_gallery_items_state
  ON community_gallery_items(state, added_at);
CREATE INDEX community_gallery_items_sequence
  ON community_gallery_items(added_seq);

-- Server-side sort preference. One row per member; an explicit choice is pinned even
-- when it matches the installation default, so changing the default does not move it.
CREATE TABLE community_gallery_preferences (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sort_mode  TEXT NOT NULL CHECK (sort_mode IN ('shuffle', 'newest', 'oldest')),
  updated_at TEXT NOT NULL
);

-- Per-account unread marker. The marker is a publication sequence issued with the listing
-- the member actually saw; a missing row compares against the account creation time.
CREATE TABLE community_gallery_views (
  user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  seen_marker INTEGER NOT NULL DEFAULT 0,
  seen_at     TEXT NOT NULL
);
