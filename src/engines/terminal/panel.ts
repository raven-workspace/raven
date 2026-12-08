import { shortHostName } from "../../lib/hostName";

/** The terminal panel's height (design spec §2.3): 360 by default, dragged between 200 and 520. */
export const PANEL_HEIGHT = { default: 360, min: 200, max: 520 } as const;

/** The panel's header, all a minimized panel keeps (design spec §2.3, Minimized). */
export const PANEL_HEADER_HEIGHT = 36;

/** How far one arrow key moves the panel's top edge. */
export const PANEL_HEIGHT_STEP = 16;

/** A height the panel may take: rounded to a pixel and held inside its range. Anything unreadable is the default. */
export function clampPanelHeight(height: number): number {
  if (!Number.isFinite(height)) return PANEL_HEIGHT.default;
  return Math.min(PANEL_HEIGHT.max, Math.max(PANEL_HEIGHT.min, Math.round(height)));
}

/**
 * The tab selected once `closed` goes from `ids` (in tab order): the one that was selected if it stays, else the tab
 * that took the closed one's place, else the one before it. `null` when no tab is left.
 */
export function selectedAfterClose(ids: readonly string[], selected: string | null, closed: string): string | null {
  const left = ids.filter((id) => id !== closed);
  if (selected !== closed && selected !== null && left.includes(selected)) return selected;
  const at = ids.indexOf(closed);
  if (left.length === 0) return null;
  return left[Math.min(Math.max(at, 0), left.length - 1)]!;
}

/**
 * A session's terminal tab label (design spec §2.3): the host it is pinned to, by its short name as every host label is
 * (README, Owner overrides, host names), or, pinned to the engagement alone, its shell's name ("zsh"), since there is
 * no host to name. `sessionTitle` is the full name, for the tooltip.
 */
export function sessionLabel(session: { hostName: string | null; shell: string }): string {
  if (session.hostName) return shortHostName(session.hostName);
  return shellName(session.shell);
}

/** A session's full label, for the tooltip (design spec §2.6, Long text): the pinned host's full name, or its shell's. */
export function sessionTitle(session: { hostName: string | null; shell: string }): string {
  return session.hostName || shellName(session.shell);
}

const shellName = (shell: string): string => shell.split("/").filter(Boolean).at(-1) ?? "shell";

/**
 * The split pane's width (design spec §2.3, §1.7): 320 by default, dragged by its left edge. The main pane keeps at
 * least 480 (about 60 columns), so a drag stops there; when the window narrows, the panel's grid takes the room from
 * the split pane first. `min` keeps a dragged split pane wide enough to read.
 */
export const SPLIT_WIDTH = { default: 320, min: 200 } as const;
export const MAIN_PANE_MIN = 480;
/** How far one arrow key moves the split pane's left edge. */
export const SPLIT_WIDTH_STEP = 16;

/**
 * A width the split pane may be dragged to: rounded to a pixel, at least `SPLIT_WIDTH.min`, and, given the panel's
 * width (`room`), no wider than leaves the main pane its 480. Anything unreadable is the default.
 */
export function clampSplitWidth(width: number, room?: number): number {
  if (!Number.isFinite(width)) return SPLIT_WIDTH.default;
  const max = room === undefined ? Number.POSITIVE_INFINITY : maxSplitWidth(room);
  return Math.min(max, Math.max(SPLIT_WIDTH.min, Math.round(width)));
}

/** The widest the split pane may be in a panel `room` wide: what leaves the main pane its 480, never under the minimum. */
export function maxSplitWidth(room: number): number {
  return Math.max(SPLIT_WIDTH.min, Math.floor(room - MAIN_PANE_MIN));
}

/** A viewport in the terminal panel (GLOSSARY: Pane). */
export type Pane = "main" | "split";

/** Which session each pane shows: the main pane one, the split pane another, or none. */
export interface Panes {
  selected: string | null;
  split: string | null;
}

/**
 * The panes once the tab `next` is selected. Selecting never moves a session between panes (owner decision on RAV-138,
 * as every terminal with splits does): a session already in a pane makes that pane the active one, in place, and any
 * other goes into the main pane, which becomes active.
 */
export function panesAfterSelect(panes: Panes, next: string): Panes & { focused: Pane } {
  if (next === panes.split) return { ...panes, focused: "split" };
  return { selected: next, split: panes.split, focused: "main" };
}

/** The session the active pane shows: the split pane's while it is active, else the main pane's. */
export function activeSession(panes: Panes & { focused: Pane }): string | null {
  return (panes.focused === "split" ? panes.split : null) ?? panes.selected;
}

/**
 * The panes once the session `closed` goes from `ids` (in tab order). Closing the split pane's session closes the
 * split pane. Closing the main pane's selects a neighbour as `selectedAfterClose` does, passing over the split pane's
 * session; when that is the only one left, it moves to the main pane and the split pane closes.
 */
export function panesAfterClose(ids: readonly string[], panes: Panes, closed: string): Panes {
  if (closed === panes.split) return { selected: selectedAfterClose(ids, panes.selected, closed), split: null };
  const others = panes.split === null ? ids : ids.filter((id) => id !== panes.split);
  const selected = selectedAfterClose(others, panes.selected, closed);
  if (selected !== null) return { selected, split: panes.split };
  return { selected: panes.split, split: null };
}

/**
 * The session to select once Target becomes `target` (RAV-138), or null to leave the selection as it is. `selected` is
 * the active pane's session, the selected tab: it stays while it is pinned to the engagement alone (its `$RHOST` is
 * empty, so nothing can cross) or already to `target`. Otherwise the session pinned to `target` that was used most
 * recently is selected (`used`, higher is later), the newest tab among those never used; with none pinned to `target`,
 * the selection stays.
 */
export function sessionForTarget(
  sessions: readonly { id: string; hostId: string | null }[],
  selected: string | null,
  target: string | null,
  used: (sessionId: string) => number,
): string | null {
  if (target === null) return null;
  const current = sessions.find((s) => s.id === selected);
  if (current && (current.hostId === null || current.hostId === target)) return null;
  let best: { id: string; at: number } | null = null;
  for (const s of sessions) {
    if (s.hostId !== target) continue;
    const at = used(s.id);
    // Later tabs win ties, so with no use recorded the newest tab is picked.
    if (best === null || at >= best.at) best = { id: s.id, at };
  }
  return best?.id ?? null;
}

/**
 * The active pane's mismatch (RAV-138, RAV-195): its session is pinned to a host other than Target, so `$RHOST` in it
 * isn't Target. Never for a session pinned to the engagement alone, and never with no Target.
 */
export function pinMismatch(session: { hostId: string | null } | null, target: string | null): boolean {
  return session !== null && session.hostId !== null && target !== null && session.hostId !== target;
}
