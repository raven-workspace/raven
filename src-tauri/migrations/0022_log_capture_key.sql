-- RAV-139: Capture files each finished command once (docs/specs/terminal.md §7). An entry Capture filed keeps the
-- key of the command it was filed from (the app run's id and Rust's number for the command), written in the same
-- transaction as the entry, so the key exists exactly when the entry does and goes when it is deleted. Additive only
-- (CONTRIBUTING, overhaul rule): one nullable column, NULL for every entry not filed by Capture, and an index that
-- keeps a key on one entry at most.
ALTER TABLE log_entries ADD COLUMN capture_key TEXT;
CREATE UNIQUE INDEX log_entries_capture_key ON log_entries (capture_key) WHERE capture_key IS NOT NULL;
