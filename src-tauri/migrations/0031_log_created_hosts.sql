-- RAV-153: Undo of a captured entry removes the hosts its save made for new IPs, even when a reload cut the save off
-- before its output was filed and the next drain finished the interpreters (docs/specs/terminal.md §7). The save makes
-- those hosts before the entry, so the entry keeps their ids, written in the same transaction as the entry, and the
-- drain hands them to the extraction as the hosts the save created. Only these ids count: Undo never guesses which
-- hosts a save made. Additive only (CONTRIBUTING, overhaul rule): one nullable column.
--
-- log_entries.created_host_ids: a JSON array of the host ids the save created; NULL when it created none.
ALTER TABLE log_entries ADD COLUMN created_host_ids TEXT;
