import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";

export interface ResizeEdgeProps {
  /**
   * Which way the edge moves. "top": the panel's top edge, up makes it taller (↑ and ↓). "left": the split pane's left
   * edge, left makes it wider (← and →).
   */
  edge: "top" | "left";
  label: string;
  /** The size the edge sets, as shown. */
  value: number;
  min: number;
  max: number;
  /** How far one arrow key moves it. */
  step: number;
  /** Asked for a new size; the owner clamps it. */
  onResize: (size: number) => void;
  className: string;
  /**
   * When this changes mid-drag, the drag goes on from where the pointer is, at the new `value`: the owner swapped what
   * the edge measures (the terminal panel restoring from minimized at the height it had).
   */
  rebaseOn?: unknown;
}

/**
 * A draggable edge of the terminal panel (design spec §2.3): a separator that a pointer drags, or ←→ / ↑↓ move by
 * `step` while it has focus, with Home and End going to `min` and `max`. The owner places and draws it.
 */
export function ResizeEdge({ edge, label, value, min, max, step, onResize, className, rebaseOn }: ResizeEdgeProps) {
  const drag = useRef<{ at: number; value: number } | null>(null);
  // Where the pointer last was during a drag, for a rebase.
  const pointer = useRef(0);
  const along = (e: { clientX: number; clientY: number }) => (edge === "top" ? e.clientY : e.clientX);
  const rebased = useRef(rebaseOn);
  useEffect(() => {
    if (rebased.current === rebaseOn) return;
    rebased.current = rebaseOn;
    if (drag.current) drag.current = { at: pointer.current, value };
  }, [rebaseOn, value]);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointer.current = along(e);
    drag.current = { at: pointer.current, value };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    // Toward the top or the left makes the box bigger: its edge moves away from the side it is docked to.
    if (!drag.current) return;
    pointer.current = along(e);
    onResize(drag.current.value + drag.current.at - pointer.current);
  };
  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
  };
  const keys: Record<string, number> = edge === "top" ? { ArrowUp: step, ArrowDown: -step } : { ArrowLeft: step, ArrowRight: -step };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const by = keys[e.key];
    const to = e.key === "Home" ? min : e.key === "End" ? max : by === undefined ? null : value + by;
    if (to === null) return;
    e.preventDefault();
    onResize(to);
  };
  return (
    <div
      role="separator"
      aria-orientation={edge === "top" ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      className={className}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
    />
  );
}
