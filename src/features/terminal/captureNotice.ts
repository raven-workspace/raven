import { create } from "zustand";
import type { CaptureEvent } from "../capture/useCaptureStore";

/** A capture event for a command Capture filed. */
export type FiledEvent = Extract<CaptureEvent, { outcome: "filed" }>;

interface CaptureNoticeState {
  /** Per session, the newest command whose notice was undone: no older one's notice comes back in its place. */
  undoneUpTo: Record<string, number>;
  undo: (sessionId: string, commandId: number) => void;
}

export const useCaptureNoticeStore = create<CaptureNoticeState>((set) => ({
  undoneUpTo: {},
  undo: (sessionId, commandId) =>
    set((s) => ({ undoneUpTo: { ...s.undoneUpTo, [sessionId]: Math.max(commandId, s.undoneUpTo[sessionId] ?? 0) } })),
}));

/**
 * The capture notice a session's pane shows (design spec §2.3): its newest finished command's, while Capture filed it.
 * A later command, filed or not, replaces it, so a skipped one (`cd`, a typo) shows none; Undo takes it away, and the
 * notice of the command before doesn't come back in its place.
 */
export function noticeFor(events: readonly CaptureEvent[], sessionId: string, undoneUpTo: number | undefined): FiledEvent | null {
  let latest: CaptureEvent | null = null;
  for (const e of events) if (e.sessionId === sessionId && (!latest || e.commandId > latest.commandId)) latest = e;
  if (!latest || latest.outcome !== "filed" || latest.commandId <= (undoneUpTo ?? 0)) return null;
  return latest;
}

/**
 * What the notice says: where the entry went (its hosts, or the engagement's log), then what its output filed, as the
 * save summary words it. `hostNames` is null while the hosts load; until then, and for a host since deleted, it names
 * no place.
 */
export function noticeText(event: FiledEvent, hostNames: ReadonlyMap<string, string> | null): string {
  const names = event.hostIds.map((id) => hostNames?.get(id)).filter((n): n is string => !!n);
  const where = event.hostIds.length === 0 ? "the engagement log" : names.length > 0 ? names.join(", ") : null;
  const lead = where ? `Captured to ${where}` : "Captured";
  const s = event.summary;
  const lines = s ? [...s.wins, ...s.counts, ...s.ticks] : [];
  return lines.length > 0 ? `${lead}: ${lines.join(", ")}` : lead;
}
