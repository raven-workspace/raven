import { create } from "zustand";

/** A pane's picture and the text it shows, taken together, so a check of the text is a check of the picture. */
export interface PaneShot {
  png: Blob;
  /** The rows the pane shows, top first, one per line. */
  text: string;
}

type Shoot = () => Promise<PaneShot>;

interface PaneShotsState {
  /** Each session drawn in a pane now, by id, with how to shoot it. A pane never mirrors another's session. */
  drawn: Record<string, Shoot>;
}

/**
 * The sessions drawn in a pane now (main or split), so Capture can screenshot the one a flag printed in right then,
 * and Retake can shoot it again (design spec §2.3, Proof). A session not in a pane (the panel hidden, another tab
 * selected) has no picture to take.
 */
export const usePaneShots = create<PaneShotsState>(() => ({ drawn: {} }));

/** A pane drawing `sessionId` now; returns its unregister, which leaves alone a pane that took the session since. */
export function registerPane(sessionId: string, shoot: Shoot): () => void {
  usePaneShots.setState((s) => ({ drawn: { ...s.drawn, [sessionId]: shoot } }));
  return () =>
    usePaneShots.setState((s) => {
      if (s.drawn[sessionId] !== shoot) return s;
      const drawn = { ...s.drawn };
      delete drawn[sessionId];
      return { drawn };
    });
}

/** The session's pane as it looks now, or null when no pane draws it. Rejects when the picture can't be made. */
export function shootSession(sessionId: string): Promise<PaneShot> | null {
  const shoot = usePaneShots.getState().drawn[sessionId];
  return shoot ? shoot() : null;
}

/** Whether a pane draws the session now. */
export const isDrawn = (sessionId: string) => (s: PaneShotsState): boolean => sessionId in s.drawn;
