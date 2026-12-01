# Raven Workspace: IDE layout design hand-off

> **This is the plan, not the app as it is.** These files show the IDE layout as designed. The app may not have caught up yet, or may have moved on. For how Raven works now, read `PRODUCT.md`, `DESIGN.md` and the code. The impeccable detector ignores this folder (`.impeccable/config.json`), so nothing here is checked as current UI.

The design files for Raven Workspace's IDE-style layout, exported as-is from the design canvas "Raven Workspace IDE layout" (version `1795743078-4374`, 2026-11-27). The mockups mount Raven's real `src/ui` components, compiled from `raven-workspace/raven` at `develop@c1e8d09`. On 2026-11-30 the canvas took the Raven design system's type change (version `1796055822-9a36`): `raven-tokens.css`, `rendered/`, every key hint, Spec 2 §2.4's font and Spec 3's lede come from that export; see [Type](#type).

## What's here

| File | What it is | Read it for |
|---|---|---|
| `Spec-1-Layout.dc.html` | Spec 1: window, chrome bar, rail, Explorer, status bar | How to build the frame around the editor |
| `Spec-2-Terminal.dc.html` | Spec 2: editor tabs, host page, terminal, capture tab | How to build the editor, terminal and capture |
| `Spec-3-Keys.dc.html` | Spec 3: keys, focus, motion, lifecycle, open questions | Key bindings, focus rules and every settled question |
| `First-version.dc.html` | Mockup: the Host View (titled "Working Copy" on the canvas) | The structure of the workspace with a host open |
| `Capture-tab.dc.html` | Mockup: the Log entry tab (titled "Capture tab" on the canvas) | The structure of capture as an editor tab |
| `rendered/` | Both mockups rendered in Chrome, script-free | The visual check: open in a browser and screenshot |
| `raven-tokens.css` | Raven's colour, type and spacing tokens as CSS, as the mockups use them | Comparing against `src/styles/tokens.css` |

The canvas export also held `ds/`, a compiled copy of `src/ui` at `develop@c1e8d09`, and `canvas.json`, the canvas index. Neither is kept here: the repo's own `src/ui` replaces the first, and the second only matters for rebuilding the canvas.

## Which source wins

The [owner overrides](#owner-overrides) win over all of these.

1. **The specs say how to build it.** Grid tracks, sizes, tokens, keys and behaviour are written out in Specs 1–3. Read them first. When a spec and a mockup disagree, the spec wins.
2. **The `.dc.html` mockups give the structure.** Every component is named outright, and the layout is the real grid markup.
3. **`rendered/` shows what it looks like.** Use it for the visual check: colour, type, spacing and copy.
4. **The repo's `DESIGN.md` and `src/ui` still govern anything these files don't cover.**

## Type

- **UI: Jost.** **Code, key hints and the terminal: Ioskeley Mono Term.** Body stays 14px.
- The specs and mockups write Shift as `󰜷` (U+F0737, the Nerd Font build's bold up arrow). The app draws Phosphor's `ArrowFatUp` instead: see the owner override below.
- The fonts the mockups embed are web subsets. The app bundles the full Term build (`src/assets/fonts/`, and for the exam PDF `src-tauri/fonts/`), without Nerd Font icons.
- Spec 2 §2.4's terminal row keeps the repo's RAV-124 wording, 20px rows with `lineHeight` over xterm.js's glyph height: Ioskeley Mono Term's 13px glyph measures 16, so it's 20/16. The 2026-11-30 export says "lineHeight 20/13", the pre-RAV-124 text.

## Owner overrides

The owner has changed these after the hand-off. **They win over the specs and the mockups**: build to them, and don't put the spec's old values back.

| Where | The spec or mockup says | Build this instead | Issue |
|---|---|---|---|
| §2.2 Host page, Facts | Groups 12px apart; the only lines are the Privesc vectors list's (a hairline on top, one under each row) | A hairline (`--line`) between every fact group and the next, whatever the group holds, empty ones included. The Privesc vectors list keeps its own lines. | RAV-101 |
| §2.2 Host page, Header | The details run's gap is 8 | 16 (`--space-lg`) between the details. The OS icon and its label keep their 4. | RAV-101 |
| §2.2 Host page, Facts | Nothing; the app gave each fact group's toggle a "Fold / Open {title}" tooltip (RAV-22) | No tooltip on the toggles, in either shell: the label is on screen. Services' `S` is listed in the Shortcuts popover instead. See `DESIGN.md`: no tooltip on a control whose label is already visible. | RAV-101 |
| §3.2 When the terminal has focus | Every key without ⌘ goes to the shell, except ⌃\` and ⌃⇧\` | Every key without ⌘ goes to the shell, except ⌃\`, ⌃⇧\` and ⌃⇧M (Maximize terminal). Most shells read ⌃⇧M as Ctrl+M (Enter), so the shell loses nothing. | RAV-134 |
| §3.1 Keys on the artboard, ⌘⇧S row | ⌘⇧S is Screenshot pane, and nothing names the report editor's strikethrough key | Both keep ⌘⇧S, scoped by focus: with focus in the report editor it is strikethrough (Ctrl+Shift+S on Linux), and everywhere else it is Screenshot pane (Ctrl+Alt+S on Linux), which never fires from the editor. The editor is never inside a terminal pane, so the two never compete. The scope is recorded in `src/lib/shortcuts.ts`. | RAV-147 |
| §1.2 Rail, App group | Lock is an IconButton ("Lock · ⌘L") that locks on a click, and nothing more | Lock still locks on a click, and gains a context menu (right-click, the keyboard's menu key or ⇧F10) of two items: "Lock" with ⌘L, and "Lock and clear" with ⌥⌘L (Ctrl+Alt+Shift+L on Linux), which also wipes every terminal session's scrollback. Lock and clear is amber on hover and focus, as a destructive menu item is. | RAV-83 |
| §3 and every key hint (Spec 3's lede, the mockups) | Shift is written `󰜷` (U+F0737, Ioskeley Mono Term's Nerd Font bold up arrow), and every key hint is in `--font-mono` | Shift is Phosphor's `ArrowFatUp` (`KeyText` in `src/ui`), 1em square, read to screen readers as ⇧. Key hints stay in `--font-mono`, and the mono font is the Term build without Nerd Font icons, so no icon licences ship. Text that can't hold an icon (a native `title`, an `aria-label`) keeps ⇧. | RAV-184 |
| §2.3 Terminal panel, Capture notice | "Inline after the output, `margin: 8px 16px`", drawn between the output and the next prompt, with nothing on when it goes | It floats over the pane's bottom-left corner, as "Copied" does, so it never resizes the session, and gains an X ("Dismiss"). It goes on the first key typed into the pane (the key still reaches the shell), on Dismiss, on Undo, or when the next finished command replaces it. The repo's Spec 2 row already says this; the mockups still draw it inline. Keep the repo's wording on a re-export. | RAV-141 |
| §1.3 Chrome bar, §1.4 Explorer, §2.1 Editor tabs | Every host name is short ("forge"), so nothing says what a long name such as `web-portal-dmz-frontend-01.dmz.acme.corp` shows as | Every place that labels a host shows its short name, by the Explorer's rule (the first DNS label; an IP or a single label as it is; the IP, then the id, when the host has no name): the Target picker's button, the editor tabs (host tabs and "Notes: " tabs) and the Explorer. The Target picker's list shows the full name, with the IP. | RAV-99 |
| §2.5 Capture tab, Body | "The paste area filling the column's height", which the app read as the tab's whole height: with the terminal closed the paste area stretched to about 1200px and a small screenshot sat centred in an empty box | The paste area is as tall as the page has room for, but never more than the right column (Title, the kind's own fields, Hosts, Ran on, Observations) and 32px, and never less than the right column. With the 360px terminal open that is the mockup's box at 1440 × 900, paste 173–471 beside Observations 383–441. With the terminal closed it stops 32px past the fields, never the whole tab. When the fields are taller than the page, the paste ends with them and the page scrolls (RAV-116). A long paste or a tall image never makes it taller. A screenshot preview spans the paste area's width from the top, scaled to fit with its aspect ratio kept. The fields stay in the right column, as drawn, and the linked host chips and "+ Host" share one line, a long name truncating in its chip. | RAV-117 |
| §2.5 Capture tab, Top row | The kind control reads "Command ⌘1, Screenshot ⌘2, HTTP ⌘3, Note ⌘4, Flag ⌘5", and the Capture tab mockup draws "Note" | The fourth kind is labelled "Other" (⌘4), everywhere the app names a kind: the log entry tab's kind control, the Log and its filters. It is still stored as `note`. The labels live in `src/features/log/kindLabels.ts`. | RAV-105 |
| §2.5 and every "nothing scrolls" in Specs 1–3 | "Nothing scrolls" (for example §2.5: "Nothing scrolls at the 360px terminal height") | The frame doesn't overflow: the window, chrome bar, rail, tab strip, panel headers and status bar never scroll, and the page is never taller or wider than the window. A content region (tab content such as the checklist, host page or Log entry tab, the Explorer's list, the terminal) may scroll inside itself, as in VS Code. See `.impeccable/design-full.md`, Scrolling. | RAV-116 |

## How to use it for UI work

1. Read the spec section the issue cites (see the section map below).
2. Read the matching `.dc.html` mockup for structure: which components, in which grid.
3. Build with the repo's own `src/ui` components and tokens. Never copy the mockup's markup or inline styles into the app.
4. For the PR's Evidence, open the `rendered/` file in a browser at 1440px wide, screenshot the area, and put it beside the `audit:visual` shot of the same area at 1440px.

**Compare screenshots at 1440px only.** At 1100px the rendered mockups only squeeze: the status bar cuts off the timebox and the privesc chips clip, instead of dropping cells as Spec 1 "At 1100px, the minimum" says. Take 1100px behaviour from the spec text, not from `rendered/`.

## Design spec sections

Issues, specs and code comments cite the design spec by section ("design spec §1.2"). Each § is one heading in a spec file:

| § | Spec | Heading |
|---|---|---|
| §1.1 | Spec 1 (`Spec-1-Layout.dc.html`) | Window grid at 1440 × 900 |
| §1.2 | Spec 1 | Rail |
| §1.3 | Spec 1 | Chrome bar (38px) |
| §1.4 | Spec 1 | Explorer (264px) |
| §1.5 | Spec 1 | Status bar (36px) |
| §1.6 | Spec 1 | Timebox states |
| §1.7 | Spec 1 | At 1100px, the minimum |
| §2.1 | Spec 2 (`Spec-2-Terminal.dc.html`) | Editor tabs (40px) |
| §2.2 | Spec 2 | Host page |
| §2.3 | Spec 2 | Terminal panel |
| §2.4 | Spec 2 | Terminal engine (not drawn, needed to build) |
| §2.5 | Spec 2 | Capture tab (New log entry) |
| §3.1 | Spec 3 (`Spec-3-Keys.dc.html`) | Keys on the artboard |
| §3.2 | Spec 3 | When the terminal has focus |
| §3.3 | Spec 3 | Motion |
| §3.4 | Spec 3 | Lifecycle |
| §3.5 | Spec 3 | Open questions |

A bare §1, §2 or §3 means the whole of Spec 1, 2 or 3.

## Reading the `.dc.html` files

They're design-canvas pages, so they only render inside the canvas, and here they don't render at all: they load `./support.js` and `ds/`, which aren't kept. Read them as code, which is straightforward:

- `<x-import component-from-global-scope="Raven.Button" variant="primary">Save</x-import>` mounts Raven's `Button` with those props. The part after `Raven.` is the `src/ui` export; attributes are props written in kebab-case (`on-change` is `onChange`). The props are in `src/ui` itself.
- `{{yes}}`, `{{noop}}` and similar are values filled in by the small script at the bottom of each file (`renderVals()`).
- Everything else is plain HTML with inline styles: the layout itself, drawn as grid.

To see them, open the files in `rendered/`. They're the same mockups with the components already drawn and the scripts removed. They're self-contained (fonts embedded, no network requests, no scripts) and open in plain Playwright.

## Naming

Some tickets use other names for the two mockups:

- **Host View** = `First-version.dc.html` and `rendered/First-version.html`
- **Log entry tab** = `Capture-tab.dc.html` and `rendered/Capture-tab.html`
