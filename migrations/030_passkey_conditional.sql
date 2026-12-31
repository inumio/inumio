-- 030 — remember which passkey authentication challenges came from conditional
-- (autofill) UI.
--
-- Safari/Passwords conditional mediation can complete a valid assertion without the
-- user-verification flag even when the relying party asked for required verification.
-- Conditional challenges request `preferred` verification and accept an assertion without
-- UV; the explicit "Sign in with a passkey" button keeps requiring UV.

ALTER TABLE passkey_challenges ADD COLUMN conditional INTEGER NOT NULL DEFAULT 0;
