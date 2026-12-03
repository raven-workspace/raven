import { create } from "zustand";
import type { CaptureEvent } from "../capture/useCaptureStore";

/** A capture event for a command Capture filed. */
export type FiledEvent = Extract<CaptureEvent, { outcome: "filed" }>;

interface CaptureNoticeState {
  /** The commands whose entries were undone from a capture notice, by Rust's number, with their sessions. */
  undone: { commandId: number; sessionId: string }[];
  undo: (sessionId: string, commandId: number) => void;
}

/**
 * What the capture notices undid (RAV-130). The capture store drops an undone command's event, as it drops the oldest
 * once it holds too many, so this is how a pane tells an undo, which takes its marks away, from an event that only
 * aged out.
 */
export const useCaptureNoticeStore = create<CaptureNoticeState>((set) => ({
  undone: [],
  undo: (sessionId, commandId) => set((s) => ({ undone: [...s.undone, { commandId, sessionId }] })),
}));

/** Whether command `commandId`'s entry was undone from its notice. */
export const wasUndone = (s: CaptureNoticeState, commandId: number): boolean => s.undone.some((u) => u.commandId === commandId);
