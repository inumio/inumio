-- 021 — the five borrowed notification sounds are replaced by the CC0 set.
--
-- Saved preferences still name the old ids. Map each row to the new id by the position
-- the old five occupied in the picker; `none` and any unknown value are left alone, and
-- the application falls back to the default for an unknown id. The new default (`blip`)
-- lives in src/shared/sounds.ts; this migration only rewrites rows that already exist.

UPDATE user_notification_settings
   SET sound = CASE sound
                 WHEN 'beep'     THEN 'blip'
                 WHEN 'chime'    THEN 'chime'
                 WHEN 'ding'     THEN 'toast'
                 WHEN 'droplet'  THEN 'kalimba'
                 WHEN 'highbell' THEN 'service-bell'
                 ELSE sound
               END
 WHERE sound IN ('beep', 'chime', 'ding', 'droplet', 'highbell');
