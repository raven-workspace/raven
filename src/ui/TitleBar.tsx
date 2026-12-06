import * as Popover from "@radix-ui/react-popover";
import { QuestionIcon, type Icon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isTypingTarget } from "../lib/keys";
import { ariaKeys, keyLabel, type Keys } from "../lib/shortcuts";
import { HintKeys, type Hint } from "./HintLine";
import { labelClass } from "./Label";
import { usePageShortcutsStore } from "./pageShortcuts";
import { cx } from "../lib/cx";
import { hasNativeTitleBar } from "../lib/platform";
import { Kbd } from "./Kbd";
import { KeyText } from "./KeyText";
import { Tooltip } from "./Tooltip";
import "./IconButton.scss";
import "./TitleBar.scss";

export interface TitleBarProps {
  /** Interactive content at the far left, after the traffic lights (e.g. the home link). */
  left?: ReactNode;
  /** Centre-left text, e.g. "Lab A — srv11". */
  title?: ReactNode;
  /** Right-aligned controls. Interactive children opt out of dragging automatically. */
  right?: ReactNode;
  className?: string;
}

/**
 * Where a non-modal drawer docks: under the title bar, never over it, so the bar's controls stay whole and the window
 * keeps its drag region. Modal panels with an overlay (Capture) cover the whole window instead.
 */
export const BELOW_TITLE_BAR = "below-title-bar";

/**
 * The 38px window chrome. The bar is the drag region (`data-tauri-drag-region`);
 * The bar's content is pinned to the window edges on every screen (owner, 2026-11-09): the controls at pr-6, the
 * wordmark after 94px on the left, which is the macOS traffic lights' 78px (titleBarStyle Overlay) plus 16px of air.
 * A window-chrome constant, not a spacing step, allowed by name in the conventions test (SPACING_ALLOWED).
 * On Linux the desktop's own title bar sits above (or none, under a tiling compositor), with nothing under the bar's
 * left edge, so the bar drops the inset (`title-bar--below-native`, docs/specs/terminal.md §3).
 */
export function TitleBar({ left, title, right, className }: TitleBarProps) {
  return (
    <div
      data-tauri-drag-region
      className={cx("title-bar", hasNativeTitleBar() && "title-bar--below-native", className)}
      data-audit-allow="off-scale-spacing"
      data-audit-reason="The 94px traffic-light inset, the convention test's TitleBar exception"
    >
      <div className="title-bar__left">{left}</div>
      {/* pointer-events-none so a drag on the text still lands on the drag region */}
      <span className="title-bar__title">{title}</span>
      <div className="title-bar__right">{right}</div>
    </div>
  );
}

/*
 * Title-bar controls are chrome, not page buttons: no border, the background only on hover. The control for the page on
 * screen (aria-current), or a drawer or popover that's open (aria-expanded), sits on the surface tint in accent, so where
 * you are reads without a row of boxes (TitleBar.scss).
 */

/** A title-bar action: the accessible name is the visible word; the key hint is decoration. */
export function TitleBarButton({
  children,
  hint,
  icon: Glyph,
  current,
  open,
  onClick,
}: {
  children: ReactNode;
  hint: Keys;
  icon?: Icon;
  /** This control's destination is the page on screen: its icon and word turn accent. */
  current?: boolean;
  /** For a drawer toggle: the drawer is open. Accent like `current`, and announced as expanded. */
  open?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      aria-expanded={open}
      className="title-bar-control title-bar-control--text"
    >
      {Glyph && <Glyph size={16} weight="regular" aria-hidden />}
      {children}
      <Kbd variant="inline" aria-hidden="true"><KeyText keys={hint} /></Kbd>
    </button>
  );
}

/** The icon-only twin of TitleBarButton (28px box); its key, if any, is in the tooltip. */
export function TitleBarIconButton({
  icon: Glyph,
  label,
  shortcut,
  current,
  onClick,
}: {
  icon: Icon;
  label: string;
  shortcut?: Keys;
  /** This control's destination is the page on screen. */
  current?: boolean;
  onClick?: () => void;
}) {
  return (
    <Tooltip side="bottom" content={<span>{label}{shortcut && <span className="tooltip__key"><KeyText keys={shortcut} /></span>}</span>}>
      <button
        type="button"
        aria-label={label}
        aria-current={current ? "page" : undefined}
        aria-keyshortcuts={shortcut && ariaKeys(shortcut)}
        onClick={onClick}
        className="title-bar-control title-bar-control--icon"
      >
        <Glyph size={16} weight="regular" aria-hidden />
      </button>
    </Tooltip>
  );
}

/** A run of title-bar controls that belong together; runs are set apart by space, never a divider. */
export function TitleBarGroup({ children }: { children: ReactNode }) {
  return <div className="title-bar-group">{children}</div>;
}

/**
 * The panel's gap from what it opens beside: the title bar's button, or on the rail the rail's outer edge (design §6.6:
 * 6 clear of the rail, not of the button).
 */
const PANEL_GAP = 6;

/** Rows of keys: each key or chord one cap in a 64 column, so the labels line up, then the label (design §6.6). */
function ShortcutList({ hints }: { hints: Hint[] }) {
  return (
    <ul className="shortcuts-popover__list">
      {hints.map((h) => (
        <li key={`${keyLabel(h.keys)} ${h.label}`} className="shortcuts-popover__row">
          <HintKeys keys={h.keys} className="shortcuts-popover__keys" />
          <span className="shortcuts-popover__label">{h.label}</span>
        </li>
      ))}
    </ul>
  );
}

function ShortcutGroup({ title, hints }: { title: string; hints: Hint[] }) {
  return (
    <section aria-label={title} className="shortcuts-popover__group">
      <h2 className={labelClass}>{title}</h2>
      <ShortcutList hints={hints} />
    </section>
  );
}

/**
 * Everywhere: one group, whose rows run on into a second column, under no heading of its own, from `continueAt` (§6.6:
 * column 3 ends at ⌘W, column 4 starts at ⌘K, so the panel stays under the window's height). Without it, one column.
 */
function EverywhereGroup({ hints, continueAt }: { hints: Hint[]; continueAt?: Hint }) {
  const at = continueAt ? hints.indexOf(continueAt) : -1;
  const columns = at > 0 ? [hints.slice(0, at), hints.slice(at)] : [hints];
  return (
    <section aria-label="Everywhere" className="shortcuts-popover__group shortcuts-popover__group--everywhere">
      <h2 className={labelClass}>Everywhere</h2>
      {columns.map((c, i) => <ShortcutList key={i} hints={c} />)}
    </section>
  );
}

/** The same row twice (L "log entry" on the host page and in Everywhere) is listed once, in the page's group. */
const sameRow = (a: Hint, b: Hint) => a.label === b.label && keyLabel(a.keys) === keyLabel(b.keys);

/**
 * The title bar's shortcut list (design §6.6), in columns 32 apart: the page's own keys (registered with
 * `usePageShortcuts`) with the groups of the surfaces on it under them (`useSurfaceShortcuts`, such as command blocks
 * with Send to terminal); then any surface group with a column of its own (the terminal panel's Terminal); then the keys
 * that work everywhere, running on into a fourth column from `continueAt`. The `?` key opens it too, unless focus is inside a surface
 * with its own list (a drawer, the palette) or a dialog. `place="rail"` is the workspace rail's foot (design §1.2): an
 * IconButton-styled trigger whose tooltip and list open to its right, the list's bottom level with the button's and
 * 6 clear of the rail (`data-shortcuts-boundary` marks the rail).
 */
export function TitleBarShortcuts({ everywhere, continueAt, place = "title-bar" }: {
  everywhere: Hint[];
  /** The `everywhere` row that starts Everywhere's second column; unset keeps one column. */
  continueAt?: Hint;
  place?: "title-bar" | "rail";
}) {
  const rail = place === "rail";
  const [open, setOpen] = useState(false);
  const [sideOffset, setSideOffset] = useState(PANEL_GAP);
  const trigger = useRef<HTMLButtonElement>(null);
  const page = usePageShortcutsStore((s) => s.page);
  const surfaces = usePageShortcutsStore((s) => s.surfaces);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const active = document.activeElement;
      if (active && (isTypingTarget(active) || active.closest("[data-hint-surface], [role=dialog]"))) return;
      e.preventDefault();
      setOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // On the rail, the offset runs from the button's edge past the rest of the rail.
  useLayoutEffect(() => {
    if (!open || !rail) return;
    const button = trigger.current;
    const boundary = button?.closest("[data-shortcuts-boundary]");
    if (!button || !boundary) return;
    setSideOffset(boundary.getBoundingClientRect().right - button.getBoundingClientRect().right + PANEL_GAP);
  }, [open, rail]);
  const pageColumn = [...(page ? [page] : []), ...surfaces.filter((g) => g.column === "page")];
  const ownColumns = surfaces.filter((g) => g.column === "own");
  const listed = [...pageColumn, ...ownColumns].flatMap((g) => g.hints);
  const rest = everywhere.filter((h) => !listed.some((l) => sameRow(l, h)));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip side={rail ? "right" : "bottom"} content={<span>Shortcuts<span className="tooltip__key">?</span></span>}>
        <Popover.Trigger asChild>
          <button
            ref={trigger}
            type="button"
            aria-label="Shortcuts"
            aria-keyshortcuts="?"
            className={rail ? "icon-button" : "title-bar-control title-bar-control--icon"}
          >
            <QuestionIcon size={16} weight="regular" aria-hidden />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          side={rail ? "right" : "bottom"}
          align="end"
          sideOffset={rail ? sideOffset : PANEL_GAP}
          className="popover-panel shortcuts-popover"
        >
          {pageColumn.length > 0 && (
            <div className="shortcuts-popover__column">
              {pageColumn.map((g) => <ShortcutGroup key={g.title} title={g.title} hints={g.hints} />)}
            </div>
          )}
          {ownColumns.map((g) => (
            <div key={g.title} className="shortcuts-popover__column">
              <ShortcutGroup title={g.title} hints={g.hints} />
            </div>
          ))}
          <EverywhereGroup hints={rest} continueAt={continueAt} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
