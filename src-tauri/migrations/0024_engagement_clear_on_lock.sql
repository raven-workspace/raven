-- RAV-83: "Clear terminal history on every lock" (docs/specs/terminal.md §6, SR-5 and SR-7) is per engagement: on, every
-- lock also wipes the scrollback of that engagement's terminal sessions. On by default for client engagements, off for
-- exam sims and labs. Additive only (CONTRIBUTING, overhaul rule): one nullable column, and every existing engagement
-- gets its kind's default. NULL, should one ever be written, also reads as the kind's default (`engagements::COLS`).
ALTER TABLE engagements ADD COLUMN clear_terminal_on_lock INTEGER CHECK (clear_terminal_on_lock IN (0, 1));
UPDATE engagements SET clear_terminal_on_lock = CASE kind WHEN 'client' THEN 1 ELSE 0 END;
