import type { ExtractionSummary } from "../../types/log";

// The capture notice in a terminal pane (design spec §2.3, RAV-130): which command it is for, and what it says.

/** What the notice needs to know of a capture event: the command, its session and what became of it. */
export interface NoticeEvent {
  commandId: number;
  sessionId: string;
  outcome: string;
}

/**
 * The event a session's notice is for: its newest finished command's, while Capture filed it. A later command,
 * filed or not, replaces it, so a skipped one (`cd`, a typo) shows none; once a command's notice goes, undone or
 * dismissed (`goneUpTo`, the newest such command in the session), neither it nor an older one's comes back.
 */
export function noticeFor<E extends NoticeEvent>(
  events: readonly E[],
  sessionId: string,
  goneUpTo: number | undefined,
): Extract<E, { outcome: "filed" }> | null {
  let latest: E | null = null;
  for (const e of events) if (e.sessionId === sessionId && (!latest || e.commandId > latest.commandId)) latest = e;
  if (!latest || latest.outcome !== "filed" || latest.commandId <= (goneUpTo ?? 0)) return null;
  return latest as Extract<E, { outcome: "filed" }>;
}

/**
 * What the notice says. When the entry's output filed something, the save summary's lines, which already say where
 * ("3 services updated on forge"); otherwise where the entry went: its hosts, or the engagement's log. `hostNames`
 * is null while the hosts load; until then, and for a host since deleted, it names no place.
 */
export function noticeText(
  filed: { hostIds: readonly string[]; summary: ExtractionSummary | null },
  hostNames: ReadonlyMap<string, string> | null,
): string {
  const s = filed.summary;
  const lines = s ? [...s.wins, ...s.counts, ...s.ticks] : [];
  if (lines.length > 0) return lines.join(", ");
  const names = filed.hostIds.map((id) => hostNames?.get(id)).filter((n): n is string => !!n);
  const where = filed.hostIds.length === 0 ? "the engagement log" : names.length > 0 ? names.join(", ") : null;
  return where ? `Captured to ${where}` : "Captured";
}
