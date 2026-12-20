-- Every saved edit to a draft bumps its version. A save names the version it was based on, so a
-- phone that was offline (or a second tab) can't silently overwrite newer edits (audit CHAOS-2).
ALTER TABLE decisions ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
