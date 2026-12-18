-- 005 — stored room summaries used when the context budget is exceeded.

CREATE TABLE room_ai_summaries (
  room_id        TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  summary        TEXT NOT NULL,
  covers_through TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);
