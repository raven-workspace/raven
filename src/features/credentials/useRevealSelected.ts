import { useEffect, useLayoutEffect, useRef } from "react";
import { revealRow } from "../../lib/revealRow";

/**
 * Keeps a list's selected row (`tr[aria-selected='true']`) in view inside its own scroller, never the page: when the
 * selection moves, and when the scroller resizes, so a list that shrinks back with the editor's room (design spec §2.9)
 * still shows it. `inset` is the sticky header's height above the rows, read at reveal time.
 *
 * Pass the scroller element itself (from a callback ref kept in state), not a ref: a list can mount without one (an
 * empty state) and gain it later, and the observer must follow it.
 */
export function useRevealSelected(
  scroller: HTMLElement | null | undefined,
  selectedId: string | undefined,
  inset: (scroller: HTMLElement) => number = () => 0,
) {
  // The latest inset, for the observer that outlives this render.
  const live = useRef(inset);
  useLayoutEffect(() => {
    live.current = inset;
  });

  useEffect(() => {
    if (scroller && selectedId) reveal(scroller, live.current);
  }, [scroller, selectedId]);

  useEffect(() => {
    if (!scroller) return;
    const ro = new ResizeObserver(() => reveal(scroller, live.current));
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [scroller]);
}

function reveal(scroller: HTMLElement, inset: (scroller: HTMLElement) => number) {
  const row = scroller.querySelector("tr[aria-selected='true']");
  if (row) revealRow(scroller, row, inset(scroller));
}
