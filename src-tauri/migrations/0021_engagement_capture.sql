-- RAV-84: Capture (docs/specs/terminal.md §7) is per engagement and on by default. Additive only (CONTRIBUTING,
-- overhaul rule): one nullable column. Every existing engagement gets 1 (on); NULL, should one ever be written, also
-- reads as on (`engagements::COLS`).
ALTER TABLE engagements ADD COLUMN capture_on INTEGER DEFAULT 1 CHECK (capture_on IN (0, 1));
