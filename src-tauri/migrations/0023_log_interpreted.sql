-- RAV-142: Capture tells an entry whose interpreters finished from one a reload cut off between saving the entry and
-- filing what its output proved (docs/specs/terminal.md §7). `interpreted_at` is when they finished: set in the same
-- transaction as the extraction when they filed something, or on its own when they found nothing to file. NULL means
-- they never finished, so the next drain runs them. Additive only (CONTRIBUTING, overhaul rule): one nullable column.
ALTER TABLE log_entries ADD COLUMN interpreted_at INTEGER;
