-- RAV-84: Capture (docs/specs/terminal.md §7) is per engagement and on by default. Additive only (CONTRIBUTING,
-- overhaul rule): one column, and every existing engagement starts with Capture on.
ALTER TABLE engagements ADD COLUMN capture_on INTEGER NOT NULL DEFAULT 1 CHECK (capture_on IN (0, 1));
