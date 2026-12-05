-- RAV-245: segment suggestions (design spec §5.2). Dismissing the DMZ suggested for one host keeps the host out of
-- every segment of its own until one is set by hand. A subnet's dismissal needs no column: it is stored as the
-- subnet's segment `none`. Additive only (CONTRIBUTING, overhaul rule): one nullable column.
--
-- hosts.segment_dismissed_at: when the suggestion was dismissed (Unix ms); NULL when it wasn't, or a segment has been
-- set by hand since.
ALTER TABLE hosts ADD COLUMN segment_dismissed_at INTEGER;
