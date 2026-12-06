# Design specs

Each spec records what a feature round set out to build and why, and it also describes what the app does now. Specs are kept current: when a merge changes behaviour a spec describes, the spec is updated through an owner-approved issue, and the line at its top says when it was last brought up to date. `PRODUCT.md` describes what Raven does today, `DESIGN.md` holds the visual rules, and the code and the merged PRs are the source of truth; a spec that disagrees with them is out of date, not a reason to change the app. Not every spec has been checked against the app since they stopped being frozen (2026-12-06): one whose date is older than a merge that touched its feature may still lag, and a fix goes through its own issue. Read a spec when you need the reasoning behind something, or before changing a feature it covers.

Specs and the other docs change only when the owner approves it, through the issue being worked on or an issue of their own; see `AGENTS.md`. An agent whose change makes a spec wrong says so in its PR instead of editing the spec.

Code comments cite specs by name and section, for example `(interpreters-and-payloads spec §3.2)`. Bare section numbers in `src/engines/report/` and `src/features/report/` (`§10.1`, `§5.7`) refer to `reports.md`, except mentions of the OffSec sample report's §4.1.

Later specs override earlier ones where they overlap, and a few sections say so explicitly (for example `reports.md` §10 and §11).

For workspace UI and behaviour, the design hand-off in [`docs/design/workspace-ide/`](../design/workspace-ide/README.md) (Specs 1–6, 2026-12-02) overrides the specs here where they overlap.

| Spec | Covers | State |
|---|---|---|
| [foundation.md](foundation.md) | The original design: engagements, hosts, capture and log, checklists, credentials, findings, cleanup, exam sims, import from old Raven, and the Ink visual direction (§8) | Shipped; §5 and §6.4 partly replaced by `pen200-stages.md` and `host-page.md` |
| [pen200-stages.md](pen200-stages.md) | Board columns and host checklist reorganised around the PEN-200 stages | Shipped |
| [arsenal-import.md](arsenal-import.md) | The Arsenal, ⌘K search, Field Manual import, the Toolkit and the "Transfer a file" generator, placeholder auto-fill | Shipped |
| [host-page.md](host-page.md) | Host page layout, facts column, in-place findings editor, CVSS builder and the NVD lookup | Shipped |
| [arsenal-reference.md](arsenal-reference.md) | The Arsenal as a command reference: categories, ranking, fill chips, copy guard, drawer and full-screen browse | Shipped |
| [interpreters-and-payloads.md](interpreters-and-payloads.md) | Output interpreters (what a pasted output proves) and the Payloads drawer and Workbench | Shipped |
| [payloads-breadth.md](payloads-breadth.md) | More paste contexts and shells, bind shells, toggles, listeners, msfvenom | Shipped |
| [credentials.md](credentials.md) | The Credentials page: test matrix with a credential dock | Shipped |
| [readability-conventions.md](readability-conventions.md) | The readability round that produced most of `DESIGN.md`'s rules and the convention tests | Shipped |
| [manual.md](manual.md) | The Manual: the Field Manual's reference notes as a full-screen reader | Shipped |
| [manual-reading.md](manual-reading.md) | The Manual's reading round: type, spacing, output blocks | Shipped |
| [prelab-batch.md](prelab-batch.md) | Fixes batched before the first lab session | Shipped |
| [network.md](network.md) | The Network section: tunnels, hops, segments and the attack-path map | Shipped |
| [reports.md](reports.md) | The Report: OffSec's grading rules, the smart draft, the editor, checks, and export | Shipped (PDF/.7z export: RAV-28, docs/adr/0002; screenshots on findings: RAV-26) |
| [terminal.md](terminal.md) | The built-in terminal (v1): sessions, Capture, history, security, Linux, and the IDE relayout around it | In progress (RAV-65 to RAV-90; docs/adr/0003) |

## Mockups

The specs link the mockups they chose (the Ink visual directions, the first layouts, and the decision sketches for Payloads, Credentials, the Manual and the Report) to their copies in git history. They were removed from the tree because they show the app as it was planned, not as it is, and the design checks were reading them as current UI. For the app as it is now, run `npm run audit:visual`: it screenshots every screen at four widths into `audit-output/shots/`.

## Older references

Some specs link to build plans, follow-up notes and audit triage under `docs/superpowers/`, and to brainstorm sketches that were never committed. The `docs/superpowers/` files were removed once their work shipped and their open items moved to Linear; find them in git history (`git log --all -- docs/superpowers`).
