-- 019 — a message can carry multiple files.
--
-- Messages used to point at at most one upload through `messages.upload_id`.
-- The composer can now select several files and turn them into one message, so
-- the relationship moves to a join table. Existing single attachments are copied
-- across before the old column is dropped; the application enforces the ten-file
-- cap and the API still returns the first attachment through the legacy singular
-- field.
--
-- `upload_id` is unique: an upload belongs to one message, and the message-create
-- route checks this before writing. `position` is the composer's selection order.

CREATE TABLE message_uploads (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  upload_id  TEXT NOT NULL UNIQUE REFERENCES uploads(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (message_id, upload_id)
);

CREATE INDEX message_uploads_message ON message_uploads(message_id, position);

INSERT INTO message_uploads (message_id, upload_id, position)
SELECT id, upload_id, 0 FROM messages WHERE upload_id IS NOT NULL;

ALTER TABLE messages DROP COLUMN upload_id;
