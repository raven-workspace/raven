import { useCallback, useState } from "react";

/** The credential dock's width beside the matrix (design spec §2.9): 400 by default, 320 to 560 by its handle. */
export const DOCK_WIDTH = { initial: 400, min: 320, max: 560 } as const;

const key = (eid: string) => `raven.credDock.width.${eid}`;
const clamp = (w: number) => Math.round(Math.min(DOCK_WIDTH.max, Math.max(DOCK_WIDTH.min, w)));

function read(eid: string): number {
  try {
    const v = Number(localStorage.getItem(key(eid)));
    return Number.isFinite(v) && v > 0 ? clamp(v) : DOCK_WIDTH.initial;
  } catch {
    return DOCK_WIDTH.initial;
  }
}

/** The dock's width for one engagement, remembered across launches (a view preference, not engagement data). */
export function useDockWidth(eid: string): [number, (w: number) => void] {
  // Keyed by engagement: another engagement's page reads its own width.
  const [state, setState] = useState(() => ({ eid, width: read(eid) }));
  const width = state.eid === eid ? state.width : read(eid);
  const setWidth = useCallback(
    (w: number) => {
      const next = clamp(w);
      setState({ eid, width: next });
      try {
        localStorage.setItem(key(eid), String(next));
      } catch {
        // Storage refused: the width still holds for this visit.
      }
    },
    [eid],
  );
  return [width, setWidth];
}
