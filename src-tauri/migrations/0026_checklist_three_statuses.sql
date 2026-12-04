-- RAV-225: a checklist step has three statuses, To do, Done and N/A (design spec §2.2). Doing goes: a step that was
-- Doing becomes To do. Only a person ever set Doing, and the domain admin cover and the host facts never overwrote it,
-- so the step is marked as set by hand (`status_manual`), which keeps them off it. An auto-tick that remembered Doing
-- remembers nothing, so unticking it gives To do.
-- Data only (CONTRIBUTING, overhaul rule): the table and its CHECK constraints stay as they are, so older builds still
-- read every row.
UPDATE checklist_items SET status = 'todo', status_manual = 1 WHERE status = 'in_progress';
UPDATE checklist_items SET auto_from = NULL WHERE auto_from = 'in_progress';
