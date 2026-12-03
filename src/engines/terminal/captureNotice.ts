import type { ExtractionSummary } from "../../types/log";

// The capture notice (design spec §2.3, RAV-130), a toast above the status bar's Bell (§1.5, cell 10): what it says.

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
