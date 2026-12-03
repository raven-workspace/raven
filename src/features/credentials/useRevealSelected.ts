import { useEffect, useLayoutEffect, useRef } from "react";
import { revealRow } from "../../lib/revealRow";

/**
 * Keeps a list's selected row (`tr[aria-selected='true']`) in view inside its own scroller, never the page: when the
 * selection moves, and when the scroller resizes, so a list that shrinks back with the editor's room (design spec §2.9)
 * still shows it. `inset` is the sticky header's height above the rows, read at reveal time.
 */
export function useRevealSelected(
  scroller: () => HTMLElement | null | undefined,
  selectedId: string | undefined,
  inset: (scroller: HTMLElement) => number = () => 0,
) {
  // The latest callbacks, for the observer that outlives this render.
  const live = useRef({ scroller, inset });
  useLayoutEffect(() => {
    live.current = { scroller, inset };
  });
  const reveal = useRef(() => {
    const el = live.current.scroller();
    const row = el?.querySelector("tr[aria-selected='true']");
    if (el && row) revealRow(el, row, live.current.inset(el));
  });

  useEffect(() => {
    if (selectedId) reveal.current();
  }, [selectedId]);

  useEffect(() => {
    const el = live.current.scroller();
    if (!el) return;
    const ro = new ResizeObserver(() => reveal.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
}
