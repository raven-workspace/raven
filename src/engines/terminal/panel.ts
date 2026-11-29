/** The terminal panel's height (design spec §2.3): 360 by default, dragged between 200 and 520. */
export const PANEL_HEIGHT = { default: 360, min: 200, max: 520 } as const;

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
 * A session's terminal tab label (design spec §2.3): the host it is pinned to, or, pinned to the engagement alone, its
 * shell's name ("zsh"), since there is no host to name.
 */
export function sessionLabel(session: { hostName: string | null; shell: string }): string {
  if (session.hostName) return session.hostName;
  return session.shell.split("/").filter(Boolean).at(-1) ?? "shell";
}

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

/** Which session each pane shows: the main pane the selected tab's, the split pane another, or none. */
export interface Panes {
  selected: string | null;
  split: string | null;
}

/**
 * The panes once the tab `next` is selected. A pane never mirrors another, so selecting the split pane's session
 * swaps the two: the split pane takes the session the main pane showed.
 */
export function panesAfterSelect(panes: Panes, next: string): Panes {
  if (next === panes.selected) return panes;
  if (next !== panes.split) return { ...panes, selected: next };
  return { selected: next, split: panes.selected };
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
