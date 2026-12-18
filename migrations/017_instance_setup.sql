-- 017 — intentionally armed first-run setup.
--
-- No row means this database is not setup-managed, which is every existing install and
-- every database created by tests or a manual `npm start`. The installer is the only
-- supported writer of the pending row, after proving a fresh database has no users.
-- Completion keeps its audit record and erases the bootstrap credential.

CREATE TABLE instance_setup (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  state             TEXT NOT NULL CHECK (state IN ('pending', 'complete')),
  token_hash        TEXT,
  token_expires_at  TEXT,
  created_at        TEXT NOT NULL,
  completed_at      TEXT,
  completed_by      TEXT REFERENCES users(id),
  -- The token is either wholly present or wholly absent; a pending setup must have a
  -- credential, and a completed setup must not retain one.
  CHECK (
    (state = 'pending' AND token_hash IS NOT NULL AND token_expires_at IS NOT NULL)
    OR
    (state = 'complete' AND token_hash IS NULL AND token_expires_at IS NULL)
  )
);
