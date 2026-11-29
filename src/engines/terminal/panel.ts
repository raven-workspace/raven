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
