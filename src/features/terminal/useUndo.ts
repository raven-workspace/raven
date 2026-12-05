import { useState } from "react";
import { reportError } from "../../lib/lockSignal";

/**
 * A notice's Undo (design spec §2.3): runs `undo`, says while it runs, and resolves true once it is done, false when it
 * failed (the error is reported, and the Undo stays to try again).
 */
export function useUndo(undo: () => Promise<void>): { undoing: boolean; run: () => Promise<boolean> } {
  const [undoing, setUndoing] = useState(false);
  const run = async () => {
    setUndoing(true);
    try {
      await undo();
      return true;
    } catch (e) {
      reportError(e);
      return false;
    } finally {
      setUndoing(false);
    }
  };
  return { undoing, run };
}
