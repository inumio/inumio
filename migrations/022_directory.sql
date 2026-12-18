-- 022 — the Directory page.
--
-- One row per account records the last time that person opened the Directory (the globe
-- in the sidebar). The globe's "new channels" hint is computed by comparing the creation
-- time of every channel visible to the account against this marker; an account with no
-- row is compared against its own creation time, so the channels that already existed
-- when they arrived are not new. The marker is per account, not per session or browser.

CREATE TABLE directory_views (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL
);
