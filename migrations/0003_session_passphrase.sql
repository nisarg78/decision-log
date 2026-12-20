-- Each session remembers a fingerprint of the passphrase it was created with. Changing the
-- APP_PASSPHRASE secret therefore signs out every device (audit SEC-06). Sessions from before
-- this migration have no fingerprint and must sign in again once.
ALTER TABLE sessions ADD COLUMN passphrase_fp TEXT;
