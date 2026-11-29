import { create } from "zustand";
import type { CaptureOutcome } from "./terminalCapture";

/**
 * What Capture did with one finished terminal command: which entry it was filed as, or why it wasn't. The terminal
 * pane marks a filed command's output lines and offers Undo from these (RAV-130); `commandId` is Rust's number for the
 * command, unique while the app runs.
 */
export type CaptureEvent = { commandId: number; sessionId: string; engagementId: string } & CaptureOutcome;

/** Events kept, newest last. Each names an entry, never its text, so nothing captured sits here. */
export const CAPTURE_EVENTS_KEPT = 200;

interface CaptureState {
  events: CaptureEvent[];
  /** Records what became of a finished command. */
  record: (event: CaptureEvent) => void;
  /** A captured entry was undone: its command no longer counts as filed. */
  undone: (entryId: string) => void;
  /** The vault locked: what was filed is engagement data, so it goes. */
  reset: () => void;
}

export const useCaptureStore = create<CaptureState>((set) => ({
  events: [],
  record: (event) => set((s) => ({ events: [...s.events, event].slice(-CAPTURE_EVENTS_KEPT) })),
  undone: (entryId) => set((s) => ({ events: s.events.filter((e) => !(e.outcome === "filed" && e.entryId === entryId)) })),
  reset: () => set({ events: [] }),
}));

/** The entry a finished command was filed as, or null when it wasn't (or was undone). */
export function filedAs(events: readonly CaptureEvent[], commandId: number): string | null {
  const event = events.find((e) => e.commandId === commandId);
  return event?.outcome === "filed" ? event.entryId : null;
}
