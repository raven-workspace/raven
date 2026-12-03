---
name: Raven
description: Ink: a keyboard-first, true-black work surface for penetration testing, with one accent used only for meaning.
colors:
  bg: "#000000"
  fg: "#ffffff"
  fg-2: "#e8e8e8"
  muted: "#a8a8a8"
  muted-2: "#c4c4c4"
  faint: "#8a8a8a"
  line: "#1f1f1f"
  line-2: "#2a2a2a"
  line-strong: "#3a3a3a"
  surface: "#0b0b0b"
  surface-hi: "#111111"
  accent: "#c6ff00"
  warn: "#e0a030"
typography:
  title:
    fontFamily: "Jost, Ioskeley Mono Term Keys, Jost Fallback, -apple-system, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "28px"
  heading:
    fontFamily: "Jost, Ioskeley Mono Term Keys, Jost Fallback, -apple-system, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: "22px"
  body:
    fontFamily: "Jost, Ioskeley Mono Term Keys, Jost Fallback, -apple-system, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
  code:
    fontFamily: "Ioskeley Mono Term, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "20px"
  meta:
    fontFamily: "Jost, Ioskeley Mono Term Keys, Jost Fallback, -apple-system, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "18px"
  label:
    fontFamily: "Jost, Ioskeley Mono Term Keys, Jost Fallback, -apple-system, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: "16px"
    letterSpacing: "0.08em"
  read-title:
    fontFamily: "Jost, Ioskeley Mono Term Keys, Jost Fallback, -apple-system, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: "32px"
  read:
    fontFamily: "Jost, Ioskeley Mono Term Keys, Jost Fallback, -apple-system, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "26px"
rounded:
  sm: "6px"
  md: "8px"
  full: "9999px"
  frame: "16px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "6": "24px"
  "8": "32px"
components:
  icon-button:
    size: "28px"
    rounded: "{rounded.sm}"
    textColor: "{colors.fg-2}"
  icon-button-hover:
    backgroundColor: "{colors.surface-hi}"
    textColor: "{colors.fg}"
  button:
    height: "32px"
    rounded: "{rounded.sm}"
    textColor: "{colors.fg-2}"
    typography: "{typography.body}"
  button-row:
    height: "28px"
    rounded: "{rounded.sm}"
    typography: "{typography.body}"
  chip:
    height: "22px"
    rounded: "{rounded.full}"
    padding: "0 8px"
    typography: "{typography.label}"
  kbd:
    height: "20px"
    rounded: "4px"
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg-2}"
  input:
    height: "32px"
    rounded: "{rounded.sm}"
    backgroundColor: "{colors.bg}"
    typography: "{typography.body}"
---

# Design System: Raven

## Overview

Raven is the owner's only tool open beside the attack VM, often in a window narrower than the screen, often against an exam clock. The owner has ADHD and autism. Every convention here serves one goal: **nothing needs parsing**. A glance finds the value, the action and the state.

These are rules, not suggestions. What ships today is not the reference: where the code and this document disagree, the code is wrong. New work follows this file, and `npm run audit:visual` plus `src/test/conventions.test.ts` enforce the mechanical parts.

## Colors

The Ink palette is unchanged: true black, hairlines, and one accent.

- **Accent (`#c6ff00`)** means something, every time. It marks:
  - selection and the current item;
  - held access (user, root, valid);
  - confirmed facts;
  - focus.

  It is never decoration. It is the rest colour of an action only for a primary action (a section header's main add, a dialog's Save); every other action rests neutral.
- **Warn (`#e0a030`)** means state that needs you: dead, locked, over time, an unfilled placeholder, a failed save. It is also the colour of a destructive action *while hovered or focused, and in its confirm step*.
- **No red in Raven's own UI.** Raven's own UI has no red; the terminal shows tool output in its own colours (design spec §2.4), red included, and keeps its green apart from the accent so tool output never reads as something Raven confirmed.

### Named Rules

- **One amber at rest.** At most one amber control at rest per screen. Destructive actions are neutral until hovered (see Components › Destructive actions).
- **Accent is meaning.** If removing the accent from an element loses no information, the element shouldn't have it.

## Typography

There are six roles and nothing else. Each is a token (`text-title`, `text-heading`, `text-body`, `text-code`, `text-meta`, `text-label`), and feature code uses only these.

The Manual is the one reading surface, and it adds two reading roles that nothing else may use: `text-read-title` (24 / 32, 600) for a note's own title, and `text-read` (15 / 26, 400) for a note's prose and lists, held to a 56ch measure (about 70 characters). In a note, section headings are `title` under a hairline, sub-headings, table captions and bold label lines are `heading` weight, inline bold is 500, and table cells are `body` at 22px leading.

| Role | Size / line | Weight | Font | Use |
|---|---|---|---|---|
| title | 20 / 28 | 600 | UI | Page and entity titles (engagement, host, settings page) |
| heading | 15 / 22 | 600 | UI | Section and panel headings; a finding title in the editor |
| body | 14 / 20 | 400–500 | UI | The default: rows, buttons, inputs, menu items, table cells |
| code | 13 / 20 | 400 | Mono | Commands, IPs, hashes, identifiers, timestamps, payloads |
| meta | 13 / 18 | 400 | UI | Helper text, secondary row lines, hint labels, warnings, empty-state text, field labels |
| label | 12 / 16 | 600, uppercase, +0.08em | UI | Section labels only |

**Fonts.** UI is Jost (variable, weight 100–900, upright and italic) and Mono is Ioskeley Mono Term, the Term build, so every glyph is one cell (400, 500, 600, 700 and italic), both bundled from `src/assets/fonts`. Mono sets code, data, every key hint and the terminal. While Jost loads, "Jost Fallback" stands in: local Arial scaled to Jost's widths and vertical metrics (`size-adjust` 95.9%, ascent 111.5%, descent 39.1%), so the swap doesn't reflow text. Jost has no key glyphs, so "Ioskeley Mono Term Keys" fills them in: the mono file, limited by `unicode-range` to the arrows and ⌃ ⌘ ⌥ ⇧ ⇥ ↵ ⌫ ⌦ ⎋, for a key that sits in a sentence. A key hint is still set wholly in mono, through `KeyText`. It isn't a separate typeface; never set it directly.

### Named Rules

- **The floor.** Nothing is below 12px, except what the artboards draw on purpose: the small chip, `chip--sm` (18 tall, 11px type), for access chips in the Explorer, on Board cards and on Network nodes (design spec §1.4, §2.6, §5.2; owner decision, RAV-249), and the Credentials matrix's host IP in mono 11/16 (§2.9). Only `text-label`, `Chip`, `Kbd` and the report evidence column's output line (mono 12/18, §5.7) use 12px. Anything else read as a sentence, a value or a warning is at least 13px.
- **No arbitrary sizes.** In `src/features/**` and `src/ui/**` a font size comes only from a type role (`@include type(<role>)`, or `var(--text-<role>)`): no literal `font-size`, and no `font` shorthand.
- **Warnings are never smaller than what they warn about.** Guard and warning lines are `text-meta` in `--warn`.
- **Uppercase is for sections, not fields.** A form field's label is `text-meta` in sentence case ("Timebox start"), in `--muted-2`. Uppercase `text-label` is only for section headings, so a field label and a section heading never look alike.
- **Data is never a label.** Column values, log kinds and service names use body, code or meta, never uppercase.

## Layout

### The grid rule

1. **Every row with two or more items, where any item varies in width, is a CSS grid with explicit tracks.** The pattern is `grid-template-columns: <fixed or max-content tracks> minmax(0, 1fr) <fixed or max-content tracks>`, in the component's own sheet. Exactly one `minmax(0,1fr)` track absorbs the slack, and it is the only one that truncates or wraps.
2. **Flexbox is allowed only for a single-line run of peers that must not wrap:** icon + label inside a button, a button group, a segmented control, the key and label of one hint. It lives inside the `src/ui` primitives (`Toolbar`, `ChipSet`), not in feature code.
   - Feature sheets (`src/features/**/*.scss`) don't use `display: flex` or `inline-flex`, `flex-direction`, `flex-wrap`, `flex-grow` (or a growing `flex`), or `justify-content: space-between`.
   - Use `grid` with `gap` for stacks, `minmax(0,1fr)` for the stretchy pane, and `ChipSet` for a wrapping set of independent chips.
3. **Rows align to the start.** Rows whose cells can grow use `align-items: start`; `align-items: center` is only for rows where every cell is guaranteed to be one line. A row's control stays on its title's line when the row opens.
4. **Glyph and icon tracks are fixed width** (`grid-template-columns: 16px minmax(0, 1fr) auto`), never `auto` around an icon.
5. **Siblings that sit side by side share their rows.** Kanban lanes, parallel columns and card grids use subgrid (or one shared header row), so every header has the same height whether its title wraps or not, and every lane's first card starts on the same line.
6. **Narrow behaviour is declared, not emergent.** Every view states what happens under 1000px: what stacks, drops or collapses. Use container queries on the pane when the pane is narrower than the window (drawers, split views).

### Spacing

The spacing scale has a 4px base, with steps of 4, 8, 12, 16, 24 and 32: `--space-xs`, `--space-sm`, `--space-md`, `--space-lg`, `--space-xl` and `--space-2xl` in tokens.css. Padding, margin and gap use only these (or their negatives, `calc(var(--space-sm) * -1)`), `0`, `auto`, a 1px hairline offset, or one of the **fine steps**: 2, 3, 6, 10, 14, 18, 20, 28, 48, 56 and 64px, written as literal px. The fine steps are what the design hand-off's artboards draw, component by component (a chip's side padding, a two-line row's 3px, a card's 20px, the Explorer's 48 and 64px indents); build what the artboard and its spec row draw, and use the six tokens for values on the scale (RAV-250). Nothing else. Geometry that isn't spacing (the title bar's 94px traffic-light inset) goes in the convention test's per-file exceptions, with its reason; so will the report editor's millimetre page margins (RAV-255) when they land in scanned SCSS.

| Between | Gap |
|---|---|
| Inside a control | 8 |
| Controls in a group | 8 |
| Rows in a list | 0 (hairline) or 8 |
| Groups in a panel | 16 |
| Sections | 24 |
| Page padding | 24 (16 under 1000px) |

### Sizes

| Element | Height |
|---|---|
| Inputs, selects, toolbar buttons | 32 |
| In-row buttons, icon buttons, segmented controls | 28 |
| List rows (minimum) | 36 |
| Two-line list rows (name + meta) | 44 |

Nothing interactive is under 24px. Controls that share a row share a height.

### Scrolling

**If it scrolls in VS Code, it may scroll in Raven. If it doesn't scroll in VS Code, it shouldn't in Raven.**

- **The frame never scrolls.** The window, chrome bar, rail, tab strip, panel headers and status bar stay put. The app window itself never overflows: the document is never taller or wider than the viewport, so nothing in the frame can scroll out of view.
- **Content regions scroll inside themselves.** Tab content (the checklist, the host page, the Log entry tab), the Explorer's list and the terminal each scroll in their own `overflow: auto` box, inside a `minmax(0, 1fr)` track that stops them pushing the frame.
- **Worked example, the Explorer:** a fixed 40px header row over a list with its own `overflow: auto` (`Explorer.scss`). The list scrolls; the "Explorer" header never does.
- **"Nothing scrolls" in the design hand-off means the frame doesn't overflow,** not that a content region can't scroll (see its Owner overrides).

`audit:visual` fails a workspace screen whose page overflows the window at 1100px or 1440px.

### Page length

A section view fits its primary job in one viewport at 900×800, and the whole page in two. Past that, it splits into tabs or gets an in-page index.

## Elevation & Depth

- Depth is hairlines (`--line`, `--line-2`) and the two surfaces (`--surface`, `--surface-hi`).
- The only shadow is on floating menus and popovers: `0 12px 32px rgba(0,0,0,.6)`.
- No glows, gradients or glass.

## Motion

Motion only explains a change: what opened, which tab is now selected. It is short, and nothing loops or performs (the lock screen is the one exception). The values live in `src/ui/motion.ts`.

- **Tabs.** The selected tab's mark is drawn once per tab list by `TabMarker` and glides to the new tab in 180ms (`cubic-bezier(0.16, 1, 0.3, 1)`): the 2px accent underline (on the report's tab rows, with `--surface-hi`; design spec §5.7). Resizes move it without a glide. The new panel fades in over 120ms, opacity only, never moving. Shared `TabsContent` does this; a hand-rolled panel uses `usePanelFade`.
- **Rail.** The current view is marked by a 2px accent bar at the slot's left edge, with no background, and the bar glides to the new item in 180ms (design spec §1.2, §3.3). Reduced motion: it jumps.
- **Expand and collapse.** Content under a disclosure goes in `Collapse`: height and opacity open in 200ms and close in 150ms, and the parent's gap is part of the motion, so the rows below slide instead of jumping. While closing it is inert. Padding goes on `contentClassName`, not the wrapper.
- **Carets.** One right caret that turns 90° in 150ms (`DisclosureCaret`, or `CARET_TURN` on an `IconButton`). Never two icons swapped.
- **Arsenal, Payloads, the Manual and Notes are editor tabs, not drawers,** and Stuck? is a work tab on the host page (design spec §2.2, §2.8, §5.3–§5.5). The report's evidence column still becomes a drawer under 1200px (design spec §5.7).
- **Terminal show and hide:** `Collapse` values, 200ms open and 150ms close; reduced motion, a 120ms fade (design spec §3.3).
- **Dialogs, ⌘K search included:** the backdrop fades (140ms) and the panel settles from 98% scale, growing from its top edge (160ms); closing takes 100ms. CSS classes `raven-overlay` and `raven-dialog`.
- **Settings** opens as an overlay over the window with the dialog motion, so the engagement underneath keeps its state (design spec §6.1). The chrome bar never moves.
- **New content in a pane that stays** (a Manual note, an Arsenal card, a Payloads generator): a 120ms fade (`useFadeOnChange`). Never keyed to typing or arrow keys: search results and a card reached with the arrow keys change instantly.
- **Not animated:** menus and pickers (they already have their own), the Explorer's selection, content that swaps in place (Full checklist), and anything a keystroke repeats many times a minute.
- **Reduced motion.** No glide, slide, scale or height change. Opened content, new panels, pages and dialogs still fade in (120–140ms); sections and drawers close at once.

## The lock screen

The lock screen (and the one-time setup screen, which shares it) is the one place Raven performs. It is sparse, seen once per session, and has nothing to compete with, so it is the single exception to "accent is meaning" and "no decorative motion". Nothing here sets a precedent for other views.

- **Ciphertext field.** A canvas of faint hex pairs (`--line`, `--line-2`, rarely `--line-strong`) in Ioskeley Mono Term, with a dithered clearing round the form. It decodes outward from the form once on entry (about 1s), then holds still.
- **Wordmark.** The full-width wordmark is the screen's only wordmark (the title bar carries none here). Each letter cycles through cipher glyphs, then snaps to its shape.
- **Pulse.** Each keystroke sends an accent ring out from the focused password field's centre. A wrong password sends a `--warn` ring and a small shake; a setup validation error sends the `--warn` ring.
- **Sweep.** On unlock, and when setup creates the vault, an accent ring clears the field outward from the password field and reveals the app (about 400ms). It plays over the app and never delays it.
- **Never blocks.** The password field is focused at once and accepts typing during the intro.
- **Reduced motion.** The field is drawn settled; there are no rings and no sweep.
- **Calm on failure.** The damaged-database restore panel has no field.

## Shapes

- Radius 6px for controls, 8px for panels, dialogs and cards, and full for chips. `--radius-frame` (16px) is the workspace frame's and nothing else's; the Settings overlay borrows it (design spec §1.1, §6.1).
- Borders are 1px.

## Components

All shared pieces live in `src/ui`. Feature code composes them and doesn't hand-roll its own version.

### Buttons and icon buttons

- **Tooltips.** One `Tooltip` (`src/ui`), on hover and on keyboard focus, under the app's single `TooltipProvider`, so moving along a toolbar opens the next tooltip at once. It is the only tooltip: shadcn's was removed, and lint keeps it from being re-added. A native `title` doesn't show on keyboard focus, so it never carries the only statement of an action or shortcut.
- **No tooltip on a visible label.** A control whose label is already on screen (a fact group's toggle, a text button) gets no tooltip: it would only repeat the label. Tooltips are for icon-only controls and for naming a key. A key such a control answers to goes in the page's Shortcuts list (`usePageShortcuts`) and in `aria-keyshortcuts`.
- **IconButton.** A 28×28 box with a 16px Phosphor icon (regular weight). It has no border at rest, `--surface-hi` on hover, and the focus ring on focus. An `aria-label` and a tooltip are required; the tooltip names the action and its shortcut ("Copy · ⌘C").
- **Icon or text.**
  - Universal verbs are icons:
    - Copy (`Copy`), Edit (`PencilSimple`), Delete (`Trash`);
    - Reveal and Hide (`Eye`, `EyeSlash`);
    - Open (`ArrowSquareOut` or `CaretRight`), Expand (`ArrowsOut`), Close (`X`);
    - Add (`Plus`), when a heading names the noun;
    - Lock (`Lock`), Settings (`Gear`);
    - sort order: `SortAscending` for oldest first and `SortDescending` for newest first. The button shows the icon for the current order and toggles it, with the order named in its tooltip and `aria-label`.
  - Text is used for:
    - domain verbs with no universal icon (Crack, Rule out, Mark removed);
    - the one primary action of a view (Add credential, Save);
    - dialog footers.
- **Brand icons** (the logos in `src/assets`) appear only where the thing is literally that tool or OS: the Metasploit lock, the Linux and Windows OS chips and pickers, and steps that run on Kali. Tool-agnostic actions get a Phosphor icon. Cracking, for example, isn't hashcat, because john cracks too.
- **One hover state.** A control has one hover treatment and one focus ring. Never two outlines stacked.
- **Shortcut hints inside a control.** A shortcut shown inside a bordered button is plain `--muted` code text with no border of its own. The bordered `Kbd` cap is only for keys standing alone.

### Row actions

- Row actions sit in a fixed-width **ActionCell** on the right, always visible, in a fixed order: the row's domain verb (text, at most one), then Copy, then Edit, then Delete.
- The column keeps its width, so nothing shifts.
- A later round may add a right-click menu for rarer actions. The icon rules leave room for it.

### Destructive actions

- In rows, Delete is a neutral `Trash` icon in `--muted`. It turns `--warn` only on hover or focus, and in its confirm dialog.
- Entity-level Delete (engagement, host) lives in the Edit dialog, not in a persistent header.
- Archive lives only in the Engagements view's actions menu. Nothing inside an engagement archives it (design spec §4.6, §4.9).
- Every destructive action keeps its confirmation, plus undo where it's cheap.
- One treatment app-wide.

### Key hints

- **Keys live in the Shortcuts popover and in tooltips.** Every key goes in the Shortcuts popover (`usePageShortcuts`, `useSurfaceShortcuts`), and in its control's tooltip where the control has one (a control with a visible label has none; see Buttons). No workspace page, palette or reference tab draws a hint line (design spec §3.1, §5.3, §6.3, §6.6).
- **Shortcuts popover:** keys in a 64px column so labels line up, each a `Kbd` cap; columns 32 apart and groups 16 apart: the page's own group, surface groups, Terminal, then Everywhere (design spec §6.6).
- **Kbd:** 20px tall, at least 20px wide, 12px Ioskeley Mono Term, `--fg-2` on `--surface`, with a `--line-strong` border. Inside a bordered control (a button, the chrome bar's search field) it is `Kbd variant="inline"`, with no border or fill.
  - Modifier and arrow keys are symbols (⌘ ⌥ ⇧ ↵ ⇥ → ←). Shift is always Phosphor's `ArrowFatUp` (`KeyText`, `src/ui`), 1em square, and read to screen readers as ⇧ (RAV-184). Text that can't hold an icon (a native `title`, an `aria-label`) keeps ⇧.
  - Named keys are words in Title case (`Esc`, `Tab`, `Space`).
  - A range is one cap: `⌥1–6`.

### Notifications

- **Notices are toasts above the Bell** at the status bar's right end (design spec §1.5, cell 10): the capture, screenshot and proof notices among them. A toast shows for 5s, held while hovered or focused, then goes into Notifications unread; the Bell keeps the three most recent. A toast sits over the window's bottom-right, never over the terminal's newest lines at the left, never over the output, and never resizes a session (design spec §1.5, §2.3).
- An IP-missing proof warning stays until Retake or Dismiss, and keeps its amber icon in the list.

### Dialogs and overlays

- Every dialog and overlay has a close `IconButton` with an `X` icon in its top-right corner, with "Close · Esc" in the tooltip. There is no "esc" key-cap button. The search palette is the exception: it drops from the chrome bar's search field with no header, and Esc closes it (design spec §6.3).
- Esc always closes the topmost overlay.
- Footer buttons are text: secondary on the left, primary on the right.

### Tables and lists

Each table declares its column policy; automatic layout never decides.

| Column | Width | Overflow |
|---|---|---|
| Identifier (credential, host, path) | `minmax(16ch, 3fr)` | One line, truncated with an ellipsis and a `title` |
| Short value (type, scope, kind, state) | `max-content` | Never wraps |
| Composite (scope + host) | n/a | Never a "·" string. Two lines in one cell (value, then meta), or two columns |
| Free text (source, notes, title) | `minmax(0, 2fr)` | The only column that may wrap, to 2 lines at most |
| Secret | `max-content` | A fixed 8-dot mask, never wraps. Reveal and Copy are icon buttons in their own tracks |
| Actions | Fixed | Never wraps; see Row actions |
| Number / time | `max-content` | `tabular-nums` |

- Header text is `text-label` and never wraps. A column is never narrower than its header.
- When its pane is narrow, a table drops its lowest-priority columns, in an order declared per table, or switches to a stacked list. It never squeezes every column. Drops use container queries on the pane, not the window, because the Explorer makes the pane narrower than the window.
- **Master–detail dock** (Credentials): selecting a row docks its detail to the right of the list, 400px wide by default, 320 to 560 by its drag handle, remembered per engagement. Close or Esc dismisses it and the list takes the full width. The selected item's secret and actions appear only there (design spec §2.9).

### Chips

- One `Chip`: 22px tall, 12px text, 8px horizontal padding, full radius.
- Variants:
  - `default`;
  - `accent`: held access, confirmed, valid;
  - `warn`: dead, locked, error.
- Chips are for state. Metadata (OS, kind, sub-label) is text in the metadata line, or the OS brand icon.
- No fact appears as a chip more than once per screen.
- A chip never sits in a track that can't contain it.
- **A status chip as a toggle.** Where a compact state flips in place (a service verdict, a privesc vector's status), the chip itself is the control:
  - a bare `button` wraps the chip and is the 28px target (`min-h-7`), with an `aria-label` naming the subject and its state;
  - the action ("Mark untested", "Set the verdict (C, U, E or D on the row)") is in a Raven `Tooltip`, which keyboard focus opens too. Never a native `title`.
  - Anything with more than two states, or not a state, is a `Button` or a `ToggleGroup`.

### Secondary options and disclosure

- **No grey text links for actions.** Everything clickable is one of:
  - a `Button`;
  - an `IconButton`;
  - a selectable list row with a hover background;
  - a `Disclosure`.

  Underlined text is only for a link to another place, inside prose.
- **`Disclosure`:** a full-width row at least 28px tall, with a caret icon, the label in `text-body` with its count ("Don't fit here (6)"), and `aria-expanded`. Space and Enter toggle it.
- **Fact groups** (host page) keep one header open or folded: the caret on the left (it only rotates), then the title as a section label. Folded, the summary sits on the line below the title. Each summary phrase reads on its own: a count before its noun ("3 services", "0 working") or a labelled value ("entry: CouchDB on 3003"). Never a bare number or an icon standing in for a word.
- **Alternatives** (other payloads that fit, other choices) are a visible list of selectable rows. They are never a middot-joined sentence.
- **Context pickers** (host, credential, OS, paste context, port) are bordered Select triggers:
  - 28px tall;
  - a `text-meta` prefix, the value in `text-body`, and a full-opacity 12px caret;
  - in the Tab order.

  An unknown required value shows an amber "Pick one" inside the control.

  Payloads lays out what it reads in its left column, each item's label over its control with the line saying where the value came from (design spec §5.5).

### Status strip and headers

- The status strip is a grid of labelled cells (`grid-auto-flow: column`, 24px gaps). Each cell is a label and a value, `nowrap`.
- The status bar's cells, left to right: LHOST, Listeners, Rooted, Flags, Metasploit, Threads, Cleanup, a spacer, Timebox, then the Notifications Bell. On the Report tab, the report's cells stand in for the first seven (design spec §1.5).
- When space runs out, whole cells drop in this order: Cleanup, Threads, Metasploit, then the rest. Timebox, Notifications and LHOST never drop (design spec §1.7). Nothing wraps or ellipsizes mid-value.
- The strip carries no hint line.
- **Host header:** one row: the host's name as the page's only `title`, its Edit host pencil right after it, then the details run (IP, OS, access, stage, threads), never out at the pane's far edge; the title truncates first (design spec §2.2). The engagement's name is in the chrome bar's Engagement picker, not on the page.
- **Host work tabs:** Next, Full checklist and Stuck? are tabs, with no buttons at the row's end (design spec §2.2).
- **Chrome bar** (38px): window controls, the Engagement and Target pickers, the search field, and Build report. Its empty space is the drag region (design spec §1.3).

### Navigation

- **Rail** (56px): the Raven mark, the view group (Explorer, Terminals, then the sections in Raven's order, then Field notes, Arsenal, Payloads, Manual), and at its foot Shortcuts, Lock and Settings. Icons only; each tooltip names the item and its key. The current view is the 2px accent bar only (design spec §1.2).
- **Explorer** (264px): a tree of the engagement, its items, then each host as a folder; its Plus opens the Add menu (design spec §1.4).

### States

- **Loading:** nothing for 150ms, then `LoadingState`: skeleton rows shaped like the content, or "Loading credentials…" in `text-meta`. A pane is never blank for more than 300ms.
- **Error:** `ErrorState`, with:
  - a title naming what failed ("Couldn't load credentials");
  - one sentence on what to do;
  - a Retry button;
  - the raw error in a collapsed Details disclosure.
- **Empty:** `EmptyState`, with a title, one sentence, and the primary action or its shortcut. An empty sub-section collapses to one line; it doesn't render an empty heading.

### Command block

One `CommandBlock` everywhere a command appears:
- boxed `text-code` on `--surface`;
- a Copy `IconButton` in a fixed right track;
- an optional `text-meta` label above;
- unfilled placeholders in `--warn`.

### Focus

- The focus ring is 2px solid `--accent` with a 2px offset. On an element that is already accent-bordered, the ring is 2px `--fg`, so focus never looks like selection.
- Focus, selection and current each look different:
  - focus: the ring;
  - selection: the one selected-row style for lists, pickers and the palette: `--surface-hi`, `--fg` text, a 2px accent bar at the left edge, radius 0 6 6 0 (square in the Explorer tree, whose rows run its full width, design spec §1.4; in the Payloads fit and Transfer method boxes the picked row is square, the box clipping it, and its name is `--accent` at 500, §5.5);
  - current navigation item: the left bar only.
- Every interactive control is reachable with Tab, or belongs to a composite widget with documented arrow keys.
- **Selection never follows the mouse.** A click or the keyboard sets the selection, and it stays put. Hover gives only a light highlight. It never changes what's selected or what the detail pane shows, so the mouse can travel over other items to reach the selected item's fields.

## Do's and Don'ts

### Do:
- **Do** lay out with CSS grid and explicit tracks, with one `minmax(0,1fr)` track per row.
- **Do** use the six type roles (plus, in the Manual only, its two reading roles), at 13px or more for anything read.
- **Do** use Phosphor icon buttons for universal verbs, with a tooltip and an `aria-label`.
- **Do** keep row actions visible in a fixed-width action column.
- **Do** align side-by-side siblings on shared rows (subgrid).
- **Do** declare what every view does under 1000px.
- **Do** scroll like VS Code: the frame never scrolls and the window never overflows; content regions scroll inside themselves (see [Scrolling](#scrolling)).
- **Do** put every key in the Shortcuts popover, and in its control's tooltip where it has one; workspace pages draw no hint line.
- **Do** show notices as toasts above the status bar's Bell, never over the terminal's newest lines.
- **Do** give a selected row the one selected-row style: `--surface-hi`, `--fg`, a 2px accent bar at the left, radius 0 6 6 0 (square in the Explorer tree; in the Payloads fit and Transfer method boxes the picked row is square, its name in `--accent` at 500, §5.5).

### Don't:
- **Don't** lay out feature code with flex (`display: flex`, `flex-direction`, `flex-wrap`, growth, `space-between`).
- **Don't** set a font size that isn't a type role, or anything under 12px (owner-approved exceptions, all drawn by the artboards: `chip--sm` at 11px, design spec §1.4; the Credentials matrix's host IP in mono 11/16, §2.9; the report evidence column's output line in mono 12/18, §5.7).
- **Don't** join structured values with " · ", " — " or " → ", in the UI or in titles Raven generates. They're for prose only.
- **Don't** make an action a grey text link.
- **Don't** use amber at rest for an action, or more than one amber control at rest per screen.
- **Don't** put Delete in a persistent header.
- **Don't** archive from inside an engagement: Archive lives only in the Engagements view.
- **Don't** put a bordered `Kbd` inside a bordered button, or an "esc" cap in a dialog corner.
- **Don't** put a tooltip on a control whose label is already visible. Tooltips are for icon-only controls and for naming a key.
- **Don't** use text glyphs (✓ ? ◐ ○ ▸ ▾ ⌄) as icons.
- **Don't** use a brand logo for a tool-agnostic action.
- **Don't** treat what already ships as approved.
