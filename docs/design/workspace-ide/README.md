# Raven Workspace: IDE layout design hand-off

> **This is the plan, not the app as it is.** These files show the IDE layout as designed. The app may not have caught up yet, or may have moved on. For how Raven works now, read `PRODUCT.md`, `DESIGN.md` and the code. The impeccable detector ignores this folder (`.impeccable/config.json`), so nothing here is checked as current UI.

The design files for Raven Workspace's IDE-style layout, exported as-is from the design canvas "Raven Workspace IDE layout" (version `1796244924-3bad`, 2026-12-02). This export replaces the 2026-11-30 one. It was checked against `raven-workspace/raven` at `develop@453ef4b` (2026-12-01): every owner override below is now in the specs and drawn on the mockups, and the repo's own edits to Spec 2 (RAV-124, RAV-141) and Spec 3 (RAV-83) are kept.

**The mockups are the authority.** They were tuned board by board. Where the app looks different from a mockup, the app changes, not the mockup, unless an owner override below says otherwise. Where a spec's text disagrees with a mockup, the mockup wins (owner override, 2026-12-02).

## What's here

| File | What it is | Read it for |
|---|---|---|
| `Spec-1-Layout.dc.html` | Spec 1: window, chrome bar, rail, Explorer, status bar | How to build the frame around the editor |
| `Spec-2-Terminal.dc.html` | Spec 2: editor tabs, host page, terminal, Log entry tab, board, log, notes, credentials | How to build the editor and what opens in it |
| `Spec-3-Keys.dc.html` | Spec 3: keys, focus, motion, lifecycle, open questions | Key bindings, focus rules and every settled question |
| `Spec-4-Engagements.dc.html` | Spec 4: the Engagements view, actions menu, first run, archive and close-out | The window with no engagement open |
| `Spec-5-Findings-Network.dc.html` | Spec 5: findings, network, Manual, Arsenal, payloads, checklist, report | The section and reference tabs, and the report editor |
| `Spec-6-Small-parts.dc.html` | Spec 6: settings, search palette, host dialog, target picker, shortcuts | The overlays and small parts |
| The 43 mockups (`*.dc.html`, below) | One board per screen or state, 1440 × 900 (Search palette states 1440 × 1300) | The structure of each screen |
| `rendered/` | Every mockup and spec rendered in Chrome, script-free | The visual check: open in a browser and screenshot |
| `raven-tokens.css` | Raven's colour, type and spacing tokens as CSS, as the mockups use them | Comparing against `src/styles/tokens.css` |
| `ds/raven/` | The compiled `src/ui` copy the mockups load, built from `develop@453ef4b` | Only for rendering the mockups; build with the repo's own `src/ui` |
| `canvas.json` | The canvas index: board positions and titles | Only for rebuilding the canvas |

In the repo, `ds/` and `canvas.json` don't need to be kept: the repo's own `src/ui` replaces the first, and the second only matters for rebuilding the canvas. `ds/` here is compiled from `develop@453ef4b`, so it matches the code. The canvas itself still loads an older copy (`develop@c1e8d09`); all 46 pages render the same with either, apart from anti-aliasing, and `rendered/` was made with this one.

### Mockups, by area

| Area | Files (`.dc.html`) | Spec |
|---|---|---|
| Host and workspace | `First-version` (Host View), `Host-facts` (Host View, facts with the terminal minimized), `Host-coverage` (Coverage opened by hand), `Host-credentials` (Host Credentials opened by hand), `Board`, `Log`, `Log-host`, `Notes`, `Capture-tab` (Log entry tab) | 1, 2 |
| Engagements | `Engagements`, `Engagements-empty`, `Archive-closeout`, `Archive-stored` | 4 |
| Credentials | `Credentials`, `Credentials-room`, `Credentials-nodock`, `Credentials-inventory` | 2 (§2.9) |
| Findings and network | `Findings`, `Finding`, `Network`, `Network-segments` | 5 |
| References | `Manual`, `Arsenal`, `Payloads`, `Payloads-SQL`, `Payloads-Transfer`, `Payloads-msfvenom` | 5 |
| Checklist | `Checklist` | 5 (§5.6) |
| Report | `Report`, `Report-front`, `Report-details`, `Report-ad`, `Report-export` | 5 (§5.7) |
| Settings and overlays | `Settings`, `Palette`, `Palette-empty`, `Palette-states`, `Target-picker`, `Shortcuts`, `Host-add`, `Host-edit` | 6 |
| Status bar and rail | `Notifications` (the Bell open), `Lock-menu` (the Lock button's context menu) | 1 (§1.5, §1.2) |

## Which source wins

> **Owner override, 2026-12-02: the artboards win over the spec text.** The written specs contain errors the design tool inserted. Where a spec row and an artboard disagree, build the artboard. This replaces the order this section gave before.

The [owner overrides](#owner-overrides) win over all of these.

1. **The `.dc.html` mockups give the structure.** Every component is named outright, and the layout is the real grid markup: its tracks, sizes, spacing and copy are what to build.
2. **`rendered/` shows what it looks like.** Colour, type, spacing and copy, as the visual check.
3. **The specs are the fallback, for what no artboard shows:** keys, focus, lifecycle, timing, and behaviour on click. Spec text that disagrees with an artboard loses. Spec text that looks wrong, even where no artboard covers it, goes to the owner as a question, citing the §; don't build it on a guess.
4. **"New" in a spec marks a change to develop** as it stood when that row was written. For Specs 1–3, the rows listed under [Changed since the 2026-11-30 export](#changed-since-the-2026-11-30-export) are what changed since develop built them, tagged or not. Check each against its artboard.
5. **The repo's `DESIGN.md` and `src/ui` still govern anything these files don't cover.**

## Rules that hold everywhere

- **Synthetic data only.** Every host, credential, finding and note in these files is made up. Never copy Field Manual vault content into fixtures, stories or screenshots, including the commands in `src/engines/library/data/fieldManual.ts`. Develop's built-in checklist goals and guides are fine.
- **One selected-row style:** `--surface-hi`, `--fg` text, a 2px accent bar at the left edge, radius 0 6 6 0. Lists, pickers and the palette all use it, with two variants the artboards draw: square in the Explorer tree, and in the Payloads fit and Transfer method boxes square with the name in `--accent` at 500 (§5.5).
- **"Root" is OS-neutral.** It names the top access level on every host, Windows and no-OS included.
- **Archive lives only in the Engagements view** (§4.9). Nothing inside an engagement archives it.

## Type

- **UI: Jost.** **Code, key hints and the terminal: Ioskeley Mono Term.** Body stays 14px.
- **Shift is Phosphor's `ArrowFatUp`** (`KeyText` in `src/ui`), 1em square, read to screen readers as ⇧ (RAV-184). Specs and key data write it ⇧. A few mockup tooltips are plain strings, so they show a text ⇧: build them with `KeyText` (also in `ds/` now).
- **Key glyphs inside UI text** (a "⌥⌘L" or "↵" in a sentence): the app draws them from "Ioskeley Mono Term Keys" (`src/styles/global.css`); the mockups draw them from a system font. Keep the app's fallback. Where this moves a line break (Settings' "Clear terminal history on lock" note fits one line in the app), the app is right.
- The fonts the mockups embed are web subsets. The app bundles the full Term build (`src/assets/fonts/`, and for the exam PDF `src-tauri/fonts/`), without Nerd Font icons.

## Owner overrides

The owner changed these after earlier hand-offs. **They win over the specs and the mockups.** As of this export every one is written into its spec row and drawn on the mockups, so the table is the record; if a spec or mockup ever disagrees with a row here, build the row here.

| Where | Build this | Issue |
|---|---|---|
| Every spec and mockup | **The artboards win over the spec text.** Build what the `.dc.html` mockup and `rendered/` draw. The spec text is the fallback for what no artboard shows (keys, focus, lifecycle, timing); spec text that looks wrong goes to the owner, citing the §. | 2026-12-02 |
| §2.5, §3.1, §6.6: the tab `L` opens | **It's the Log entry tab, everywhere** (the tab, the Shortcuts popover's `L` row, empty states, docs). "Capture" names only Session Capture, the automatic filing from the terminal. Where an artboard or spec says "capture tab" or labels `L` "capture", build "Log entry tab" / "log entry". Owner, 2026-12-02. | RAV-268 |
| §2.2 Host page, Facts | A hairline (`--line`) between every fact group and the next, whatever the group holds, empty ones included, with 12 under it. **These are the only lines in the column:** the Privesc vectors list has no line on top and none under its rows (develop draws both; remove them). No tooltip on the group toggles: the label is on screen. Services' `S` is in the Shortcuts popover. | RAV-101 |
| §2.2 Host page, Header | 16 (`--space-lg`) between the details. The OS icon and its label keep their 4. | RAV-101 |
| §3.2 When the terminal has focus | Every key without ⌘ goes to the shell, except ⌃\`, ⌃⇧\` and ⌃⇧M (Maximize terminal). Most shells read ⌃⇧M as Ctrl+M (Enter), so the shell loses nothing. | RAV-134 |
| §3.1 Keys, ⌘⇧S | Scoped by focus: in the report editor, strikethrough (Ctrl+Shift+S on Linux); everywhere else, Screenshot pane (Ctrl+Alt+S on Linux), which never fires from the editor. Recorded in `src/lib/shortcuts.ts`. | RAV-147 |
| §1.2 Rail, App group | Lock locks on a click and has a context menu (right-click, the menu key or ⇧F10): "Lock" ⌘L and "Lock and clear" ⌥⌘L (Ctrl+Alt+Shift+L on Linux), which also wipes every session's scrollback, amber on hover and focus. | RAV-83 |
| §3 and every key hint | Shift is Phosphor's `ArrowFatUp` (`KeyText`), never the Nerd Font glyph U+F0737. Text that can't hold an icon (a native `title`, an `aria-label`) keeps ⇧. | RAV-184 |
| §2.3 Terminal panel, Capture notice | **Replaced.** Nothing floats over the pane any more: the capture, screenshot and proof notices are toasts above the status bar's Bell (§1.5, cell 10), and the three most recent are kept in Notifications. Develop's notice over the pane's bottom-left (RAV-141) goes. | RAV-141 |
| §1.3, §1.4, §2.1, §6.5 Host names | Every place that labels a host shows its short name (the first DNS label; an IP or a single label as it is; the IP, then the id, when the host has no name). The Target picker's list shows the full name, with the IP. | RAV-99 |
| §2.5 Log entry tab, Paste | As tall as the page has room for, never more than the right column and 32px, never less than the right column. With the terminal closed it stops 32px past the fields. A long paste or tall image never makes it taller. | RAV-117 |
| §2.5 Log entry tab, kinds | The fourth kind is "Other" (⌘4) everywhere the app names a kind; still stored as `note`. Labels in `src/features/log/kindLabels.ts`. | RAV-105 |
| Every "nothing scrolls" | The frame never overflows: window, chrome bar, rail, tab strip, panel headers and status bar never scroll. A content region may scroll inside itself. See `.impeccable/design-full.md`, Scrolling. | RAV-116 |
| §5.7 Report, Page | The sheet's bottom margin is 95px, worked out from the PDF's 24mm like every other sheet value (`sheetGeometry`), not the 94 the `Report` artboards draw. No line break moves. | RAV-289 |
| §1.4 Explorer, Opening | A host's Findings folder row opens nothing, like the engagement row: a click anywhere on it, or Enter or Space, folds or unfolds it. Every other row opens in a tab; a host's findings open from the finding rows inside the folder. Owner, 2026-12-16: kept as built. | RAV-286 |
| §2.4 Terminal engine | 20px rows: `lineHeight` 20/16, since xterm.js multiplies Ioskeley Mono Term's 16px glyph, not the font size. | RAV-124 |

## Changed since the 2026-11-30 export

Develop has built Specs 1–3 as they stood on 2026-11-30. These rows changed since then; read each in full before changing the app. Rows marked *(override)* only write an owner override above into the spec, and develop already does them.

**Spec 1**
- **§1.2 Rail:** Items, in order (Payloads between Arsenal and Manual); Icons (Explorer `TreeView`, Findings `ListMagnifyingGlass`, Payloads `Package`); Button (Payloads P); App group *(override, RAV-83; the menu is drawn on `Lock-menu`)*.
- **§1.3 Chrome bar, 3: search:** the placeholder is the palette's own, "Search commands, cards, this engagement, the Manual", one line with an ellipsis; a click or ⌘K turns the field into the palette (§6.3).
- **§1.4 Explorer:** rebuilt as a tree. The whole section is new; the Nov 30 rows (List, Group header, Host row, Selected host, Services under a host, Note, finding, log rows) are gone. The Plus opens an Add menu.
- **§1.5 Status bar:** new row "1–7": on the Report tab the cells are the report's (§5.7). New cell 10, **Notifications**: a Bell at the right end, filled in `--accent` while anything is unread; new notices show as a toast above it for 5s, and a click opens the three most recent (`Notifications` artboard). It never drops at 1100 (§1.7).

**Spec 2**
- **§2.2 Host page:** Header *(override, RAV-101)*; Body (a 1px divider between facts and work, flush to the terminal); Facts *(override, RAV-101, plus no lines on the Privesc vectors list)*; Work tabs (Next ⌥1, Full checklist ⌥2, Stuck? ⌥3 or H as tabs, no buttons); Goal row (Next) (develop's `HostChecklist`, status button To do / Done / N/A).
- **§2.3 Terminal panel:** Panel (top edge `--line-strong`); Header actions (Toggle "Session Capture", small, key in its tooltip; Minimize); new row Minimized; Capture notice, Screenshot and Proof (their notices are toasts above the Bell, §1.5; a screenshot's toast has Edit, which opens the entry's edit in the log for its caption; an IP-missing proof warning stays until Retake or Dismiss); Suggestion (a compact chip, 28 tall, with Insert and a Dismiss X).
- **§2.5 Log entry tab:** Opens from (the Explorer's Add menu); Page *(override, RAV-116)*; Top row ("Other" ⌘4, *override, RAV-105*); Left: Paste *(override, RAV-117)*; Right: fields and the new Hosts field (a multiselect combobox).
- **§2.6 Board, and long text; §2.7 Log; §2.8 Notes; §2.9 Credentials:** new sections.

**Spec 3**
- **§3.1 Keys:** new ?+ and ?x (closing a thread, §2.8); ⌘N (Explorer Add menu); ⌘⇧C (Session Capture); ⌘⇧S *(override, RAV-147)*; L (Explorer Add menu).
- **§3.2:** the rule *(override, RAV-134)*.
- **§3.5 Open questions:** 10 (Session Capture, was "Capture to engagement"); new 17 (adding to the tree).

**Mockups:** `First-version` and `Capture-tab` now draw the overrides above, the tree Explorer, Session Capture, the Bell (with the capture toast on `First-version`) and the compact suggestion. Every other mockup, and Specs 4–6, are new in this export.

**Added 2026-12-02 (evening):** the host facts. Spec 2 §2.2's Facts row gives every host one group order (Coverage, Services, Host Credentials, Who am I, Privesc vectors, Other accounts); the phase only opens and folds groups, and a group opened or folded by hand stays that way (RAV-272). New rows: Other accounts, Coverage, Host Credentials. New mockups: `Host-facts`, `Host-coverage`, `Host-credentials`. The other mockups had small updates.

**Added 2026-12-05:** the status bar leaves the frame. It is the window's own bottom row (window rows `38px minmax(0, 1fr) 36px`, window padding right only), under the frame and indented 56px to start where the frame does, with no border of its own: the frame's rounded bottom edge is the line above it, and the frame's grid is the body alone. Spec 1 §1.1 and §1.5 say so; the toast, the Notifications popover, the Lock menu and the Shortcuts popover keep their places relative to the status bar. Every mockup with a status bar is redrawn.

## How to use it for UI work

1. Open the issue's `.dc.html` artboard for structure (which components, in which grid, at which sizes) and its `rendered/` page for the look.
2. Read the spec section the issue cites (see the section map below) for what the artboard can't show: keys, focus, lifecycle, timing, what a click does.
3. Build with the repo's own `src/ui` components and tokens. Never copy the mockup's markup or inline styles into the app.
4. For the PR's Evidence, open the `rendered/` file in a browser at 1440px wide, screenshot the area, and put it beside the `audit:visual` shot of the same area at 1440px.

**Compare screenshots at 1440px only.** At 1100px the rendered mockups only squeeze: the status bar cuts off the timebox and the privesc chips clip, instead of dropping cells as Spec 1 "At 1100px, the minimum" says. Take 1100px behaviour from the spec text, not from `rendered/`.

## Design spec sections

Issues, specs and code comments cite the design spec by section ("design spec §1.2"). Each § is one heading in a spec file. A bare §1 to §6 means that whole spec.

| § | Spec | Heading |
|---|---|---|
| §1.1 | Spec 1 (`Spec-1-Layout.dc.html`) | Window grid at 1440 × 900 |
| §1.2 | Spec 1 | Rail |
| §1.3 | Spec 1 | Chrome bar (38px) |
| §1.4 | Spec 1 | Explorer (264px): a tree |
| §1.5 | Spec 1 | Status bar (36px) |
| §1.6 | Spec 1 | Timebox states |
| §1.7 | Spec 1 | At 1100px, the minimum |
| §2.1 | Spec 2 (`Spec-2-Terminal.dc.html`) | Editor tabs (40px) |
| §2.2 | Spec 2 | Host page |
| §2.3 | Spec 2 | Terminal panel |
| §2.4 | Spec 2 | Terminal engine (not drawn, needed to build) |
| §2.5 | Spec 2 | Capture tab (New log entry), the Log entry tab |
| §2.6 | Spec 2 | Board, and long text |
| §2.7 | Spec 2 | Log |
| §2.8 | Spec 2 | Notes |
| §2.9 | Spec 2 | Credentials |
| §3.1 | Spec 3 (`Spec-3-Keys.dc.html`) | Keys on the artboard |
| §3.2 | Spec 3 | When the terminal has focus |
| §3.3 | Spec 3 | Motion |
| §3.4 | Spec 3 | Lifecycle |
| §3.5 | Spec 3 | Open questions |
| §4.1 | Spec 4 (`Spec-4-Engagements.dc.html`) | Window at home |
| §4.2 | Spec 4 | Page |
| §4.3 | Spec 4 | Resume |
| §4.4 | Spec 4 | Active |
| §4.5 | Spec 4 | Past |
| §4.6 | Spec 4 | Actions menu |
| §4.7 | Spec 4 | First run |
| §4.8 | Spec 4 | Keys |
| §4.9 | Spec 4 | Archive and close-out |
| §5.1 | Spec 5 (`Spec-5-Findings-Network.dc.html`) | Findings |
| §5.2 | Spec 5 | Network |
| §5.3 | Spec 5 | Manual |
| §5.4 | Spec 5 | Arsenal |
| §5.5 | Spec 5 | Payloads |
| §5.6 | Spec 5 | Engagement checklist |
| §5.7 | Spec 5 | Report |
| §6.1 | Spec 6 (`Spec-6-Small-parts.dc.html`) | Settings overlay |
| §6.2 | Spec 6 | Settings panels |
| §6.3 | Spec 6 | Search palette |
| §6.4 | Spec 6 | Host dialog |
| §6.5 | Spec 6 | Target picker |
| §6.6 | Spec 6 | Shortcuts |

## Reading the `.dc.html` files

They're design-canvas pages, so they only render inside the canvas (or here, with `ds/` beside them and a small loader); in the repo they don't render at all. Read them as code, which is straightforward:

- `<x-import component-from-global-scope="Raven.Button" variant="primary">Save</x-import>` mounts Raven's `Button` with those props. The part after `Raven.` is the `src/ui` export; attributes are props written in kebab-case (`on-change` is `onChange`). The props are in `src/ui` itself.
- `{{yes}}`, `{{noop}}`, `{{optOs}}` and similar are values filled in by the small script at the bottom of each file (`renderVals()`).
- Everything else is plain HTML with inline styles: the layout itself, drawn as grid.

To see them, open the files in `rendered/`. They're the same pages with the components already drawn and the scripts removed. They're self-contained (fonts embedded, no network requests, no scripts), open in plain Playwright, and scroll, so the long specs read top to bottom.

## Naming

Some tickets use other names for the mockups:

- **Host View** = `First-version.dc.html` and `rendered/First-version.html` (titled "Host View" on the canvas; "Working Copy" in older hand-offs)
- **Log entry tab** = `Capture-tab.dc.html` and `rendered/Capture-tab.html`

The Figma imports are flattened: every layer is absolutely positioned. Don't take layout from them; take it from the specs and these files.
