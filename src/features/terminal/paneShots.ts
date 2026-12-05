import { create } from "zustand";

/** A pane's picture and the text it shows, taken together, so a check of the text is a check of the picture. */
export interface PaneShot {
  png: Blob;
  /** The rows the pane shows, top first, one per line. */
  text: string;
}

/** A drawn pane: what it shows as text (cheap), and its picture with that text (renders a PNG). */
export interface DrawnPane {
  read: () => Promise<string>;
  shoot: () => Promise<PaneShot>;
}

interface PaneShotsState {
  /** Each session drawn in a pane now, by id. A pane never mirrors another's session. */
  drawn: Record<string, DrawnPane>;
}

/**
 * The sessions drawn in a pane now (main or split), so Capture can screenshot the one a flag printed in right then,
 * and Retake can shoot it again (design spec §2.3, Proof). A session not in a pane (the panel hidden, another tab
 * selected) has no picture to take.
 */
export const usePaneShots = create<PaneShotsState>(() => ({ drawn: {} }));

/** A pane drawing `sessionId` now; returns its unregister, which leaves alone a pane that took the session since. */
export function registerPane(sessionId: string, pane: DrawnPane): () => void {
  usePaneShots.setState((s) => ({ drawn: { ...s.drawn, [sessionId]: pane } }));
  return () =>
    usePaneShots.setState((s) => {
      if (s.drawn[sessionId] !== pane) return s;
      const drawn = { ...s.drawn };
      delete drawn[sessionId];
      return { drawn };
    });
}

/** The session's pane as it looks now, or null when no pane draws it. Rejects when the picture can't be made. */
export function shootSession(sessionId: string): Promise<PaneShot> | null {
  return usePaneShots.getState().drawn[sessionId]?.shoot() ?? null;
}

/** What the session's pane shows now, as text, or null when no pane draws it. */
export function readSession(sessionId: string): Promise<string> | null {
  return usePaneShots.getState().drawn[sessionId]?.read() ?? null;
}

/** Whether a pane draws the session now. */
export const isDrawn = (sessionId: string) => (s: PaneShotsState): boolean => sessionId in s.drawn;
