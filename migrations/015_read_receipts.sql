-- 015 — per-message read receipts (Detailed Read Receipts).
--
-- The message-level check itself uses room_members.last_read_at. This table only
-- records who read each message, for the optional Read by list. Rows are written at
-- send for the sender (when the sender is human) and when a reader's marker crosses a
-- message. The message, user and room cascades keep a room delete clean; soft-deleted
-- messages have their receipts removed by the delete/prune paths.

CREATE TABLE message_reads (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id    TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  read_at    TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX message_reads_room_user ON message_reads(room_id, user_id);
CREATE INDEX message_reads_message ON message_reads(message_id);
