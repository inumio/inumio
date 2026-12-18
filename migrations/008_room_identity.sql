-- 008 — room identity: custom icon and channel privacy.
--
-- Existing rooms become private on migration: before this column they were already
-- invite-only, so keeping them private preserves every current membership boundary.
-- New channels are created explicitly public or private by the API.

ALTER TABLE rooms ADD COLUMN is_private INTEGER NOT NULL DEFAULT 1 CHECK (is_private IN (0, 1));
ALTER TABLE rooms ADD COLUMN icon_file TEXT;
ALTER TABLE rooms ADD COLUMN icon_mime TEXT;
ALTER TABLE rooms ADD COLUMN icon_version TEXT;
