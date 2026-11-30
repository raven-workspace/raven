import { create } from "zustand";
import type { CaptureEvent } from "../capture/useCaptureStore";

/** A capture event for a command Capture filed. */
export type FiledEvent = Extract<CaptureEvent, { outcome: "filed" }>;

interface CaptureNoticeState {
  /** The commands whose entries were undone from a pane's notice, by Rust's number, with their sessions. */
  undone: { commandId: number; sessionId: string }[];
  /** By session, the newest command whose notice was dismissed (X, or a key typed into the pane); its entry stays. */
  dismissed: Record<string, number>;
  undo: (sessionId: string, commandId: number) => void;
  dismiss: (sessionId: string, commandId: number) => void;
}

/**
 * What the terminal panes' capture notices undid (RAV-130) and dismissed (RAV-141). The capture store drops an undone
 * command's event, as it drops the oldest once it holds too many, so this is how a pane tells an undo from an event
 * that only aged out. A dismissed notice is kept here, not in the view, so it doesn't come back when the pane remounts.
 */
export const useCaptureNoticeStore = create<CaptureNoticeState>((set) => ({
  undone: [],
  dismissed: {},
  undo: (sessionId, commandId) => set((s) => ({ undone: [...s.undone, { commandId, sessionId }] })),
  dismiss: (sessionId, commandId) =>
    set((s) => (s.dismissed[sessionId] !== undefined && s.dismissed[sessionId] >= commandId ? s : { dismissed: { ...s.dismissed, [sessionId]: commandId } })),
}));

/** The newest command undone in `sessionId`, if any. */
export const undoneUpTo = (s: CaptureNoticeState, sessionId: string): number | undefined =>
  s.undone.reduce<number | undefined>((max, u) => (u.sessionId === sessionId && u.commandId > (max ?? 0) ? u.commandId : max), undefined);

/** The newest command in `sessionId` whose notice went, undone or dismissed, if any: no notice up to it shows again. */
export const noticeGoneUpTo = (s: CaptureNoticeState, sessionId: string): number | undefined => {
  const undone = undoneUpTo(s, sessionId);
  const dismissed = s.dismissed[sessionId];
  if (undone === undefined) return dismissed;
  return dismissed === undefined ? undone : Math.max(undone, dismissed);
};

/** Whether command `commandId`'s entry was undone from its notice. */
export const wasUndone = (s: CaptureNoticeState, commandId: number): boolean => s.undone.some((u) => u.commandId === commandId);
