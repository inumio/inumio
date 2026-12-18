-- 004 — per-room Inumio Intelligence state (the five fields the /ai modal owns).

CREATE TABLE room_ai_state (
  room_id    TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  enabled    INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  gating     TEXT NOT NULL CHECK (gating IN ('gated', 'gateless')),
  allowed    TEXT NOT NULL DEFAULT '[]',
  effort     TEXT NOT NULL CHECK (effort IN ('low', 'medium', 'high', 'default')),
  temp       REAL,
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id)
);
