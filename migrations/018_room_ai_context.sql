-- 018 — `/ai clear` forgets what a room's replies remember.
--
-- Replies are built from the room's chat history plus a stored compaction summary.
-- `/ai clear` must not delete the room's own messages, so it records the highest
-- message rowid that existed when it ran. AI context reads only messages after that
-- boundary; the next prompt (inserted after the clear) is still included. Soft
-- deletes keep rowids stable, and deleting the room cascades this row away.

CREATE TABLE room_ai_context (
  room_id              TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  cleared_before_rowid INTEGER NOT NULL,
  cleared_at           TEXT NOT NULL
);
