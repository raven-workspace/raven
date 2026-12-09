-- RAV-317: subnet names suggested from AD sites and subnets (design spec §5.2, Segment suggestions, source 4).
-- Dismissing a suggested name keeps it from coming back, and sets no segment, so it needs its own column: a segment's
-- dismissal is the subnet's segment `none`. Additive only (CONTRIBUTING, overhaul rule): one nullable column.
--
-- subnets.name_dismissed_at: when the subnet's suggested name was dismissed (Unix ms); NULL when it wasn't, or a name
-- has been set since. A row that holds only this (no segment, no name) is kept.
ALTER TABLE subnets ADD COLUMN name_dismissed_at INTEGER;
