-- 023 — the workspace assistant account can follow the name the operator chose.
--
-- The bot account is the one `users` row that is not a person. The flag lets the runtime
-- keep finding the same account after its handle changes; messages, mentions and receipts
-- key off the account id, not its username.

ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1));
