import { create } from "zustand";
import type { CaptureEvent } from "../capture/useCaptureStore";

/** A capture event for a command Capture filed. */
export type FiledEvent = Extract<CaptureEvent, { outcome: "filed" }>;

interface CaptureNoticeState {
  /** The commands whose entries were undone from a pane's notice, by Rust's number, with their sessions. */
  undone: { commandId: number; sessionId: string }[];
  undo: (sessionId: string, commandId: number) => void;
}

/**
 * What the terminal panes' capture notices undid (RAV-130). The capture store drops an undone command's event, as it
 * drops the oldest once it holds too many, so this is how a pane tells an undo from an event that only aged out.
 */
export const useCaptureNoticeStore = create<CaptureNoticeState>((set) => ({
  undone: [],
  undo: (sessionId, commandId) => set((s) => ({ undone: [...s.undone, { commandId, sessionId }] })),
}));

/** The newest command undone in `sessionId`, if any. */
export const undoneUpTo = (s: CaptureNoticeState, sessionId: string): number | undefined =>
  s.undone.reduce<number | undefined>((max, u) => (u.sessionId === sessionId && u.commandId > (max ?? 0) ? u.commandId : max), undefined);

/** Whether command `commandId`'s entry was undone from its notice. */
export const wasUndone = (s: CaptureNoticeState, commandId: number): boolean => s.undone.some((u) => u.commandId === commandId);
