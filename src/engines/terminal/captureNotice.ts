import type { ExtractionSummary } from "../../types/log";

// The capture notice (design spec §2.3, RAV-130), a toast above the status bar's Bell (§1.5, cell 10): what it says.

/** A save summary count of what a scan filed on a host ("3 services updated on forge"), as the notice says it. */
const UPDATED_ON = /^(\d+ \S+) updated on (.+)$/;

/**
 * What the notice says. When the entry's output filed something, the save summary's lines, which already say where,
 * with a scan's count said as the notice says it ("4 services captured to forge", as the artboards draw it);
 * otherwise where the entry went: its hosts, or the engagement's log. `hostNames` is null while the hosts load; until
 * then, and for a host since deleted, it names no place.
 */
export function noticeText(
  filed: { hostIds: readonly string[]; summary: ExtractionSummary | null },
  hostNames: ReadonlyMap<string, string> | null,
): string {
  const s = filed.summary;
  const lines = s ? [...s.wins, ...s.counts.map((c) => c.replace(UPDATED_ON, "$1 captured to $2")), ...s.ticks] : [];
  if (lines.length > 0) return lines.join(", ");
  const where = whereText(filed.hostIds, hostNames);
  return where ? `Captured to ${where}` : "Captured";
}

/**
 * Where an entry went, as a notice names it: its hosts by the names `hostNames` holds, or the engagement's log when it
 * went on none. Null until the hosts load, and for hosts since deleted: then the notice names no place.
 */
export function whereText(hostIds: readonly string[], hostNames: ReadonlyMap<string, string> | null): string | null {
  if (hostIds.length === 0) return "the engagement log";
  const names = hostIds.map((id) => hostNames?.get(id)).filter((n): n is string => !!n);
  return names.length > 0 ? names.join(", ") : null;
}

/**
 * What a pane screenshot's notice says (design spec §2.3): "Screenshot saved to forge", naming its hosts by the short
 * names `hostNames` holds, or the engagement's log when it went on none. Until the hosts load, and for a host since
 * deleted, it names no place.
 */
export function screenshotNoticeText(hostIds: readonly string[], hostNames: ReadonlyMap<string, string> | null): string {
  const where = whereText(hostIds, hostNames);
  return where ? `Screenshot saved to ${where}` : "Screenshot saved";
}
