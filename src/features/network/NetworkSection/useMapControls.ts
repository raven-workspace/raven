import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ARROW_PAN, panBy, stepScale, wheelView, zoomAt, type Point, type Size, type View } from "../../../engines/network/view";
import { isDialogOpen, isTypingTarget, useKeydown } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";

/** A drag shorter than this is a click, and the click goes through. */
const DRAG_PX = 3;
/** What a plain drag never starts on: a node, a control. Space + drag starts anywhere. */
const NOT_EMPTY = ".map-node, a, button, input, textarea, select, [role='menu'], [role='menuitem']";

/** Safari's (WKWebView's) trackpad pinch: a scale from the gesture's start. */
interface GestureLike extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

export interface MapControls {
  /** Moves the view; `ease` for the zoom changes that ease (buttons, keys, fit), never for a drag or a wheel. */
  setView: (view: View, ease?: boolean) => void;
  zoomStep: (dir: 1 | -1) => void;
  zoomTo: (scale: number) => void;
  fit: () => void;
  /** Spread on the map's viewport: the drag to pan, and the arrow keys while it has focus. */
  viewport: {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
  };
  /** Space is held over the map: a drag anywhere pans. */
  spaceHeld: boolean;
  /** A drag is panning the map. */
  panning: boolean;
}

/**
 * The network map's pan and zoom inputs (design §5.2, Pan and zoom), as Figma and FigJam take them. Two-finger scroll
 * and the wheel pan (⇧ sideways); pinch and ⌘ / Ctrl + scroll zoom around the pointer, on `pane` (the whole map,
 * overlays included). Dragging empty map pans, and so does Space + drag anywhere. ⌘=, ⌘− and ⌘0 step and reset the
 * zoom around the centre, ⇧1 fits; none of them from a terminal pane, a text field or a dialog. With the map focused,
 * the arrow keys pan 48px.
 */
export function useMapControls({ pane, size, view, onView, fitView, on }: {
  /** The map's pane element, which takes the wheel and pinch. */
  pane: HTMLElement | null;
  size: Size | undefined;
  view: View;
  onView: (view: View, ease: boolean) => void;
  fitView: () => View | undefined;
  /** False while there is no map to move (no hosts yet): every input does nothing. */
  on: boolean;
}): MapControls {
  // The latest of everything, for listeners attached once.
  const live = useRef({ view, size, onView, fitView, on });
  useEffect(() => {
    live.current = { view, size, onView, fitView, on };
  });

  const setView = (next: View, ease = false) => live.current.onView(next, ease);
  const centre = (): Point => ({ x: (live.current.size?.width ?? 0) / 2, y: (live.current.size?.height ?? 0) / 2 });
  const zoomTo = (scale: number) => setView(zoomAt(live.current.view, scale, centre()), true);
  const zoomStep = (dir: 1 | -1) => zoomTo(stepScale(live.current.view.scale, dir));
  const fit = () => {
    const v = live.current.fitView();
    if (v) setView(v, true);
  };

  // Wheel and pinch: non-passive, so the webview neither scrolls nor zooms itself.
  useEffect(() => {
    if (!pane) return;
    const at = (e: { clientX: number; clientY: number }): Point => {
      const r = pane.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onWheel = (e: WheelEvent) => {
      if (!live.current.on || isDialogOpen()) return;
      e.preventDefault();
      live.current.onView(wheelView(live.current.view, e, at(e)), false);
    };
    let last = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      last = 1;
    };
    const onGestureChange = (e: Event) => {
      // The webview never zooms itself; the map doesn't zoom behind a dialog.
      e.preventDefault();
      if (!live.current.on || isDialogOpen()) return;
      const g = e as GestureLike;
      const v = live.current.view;
      live.current.onView(zoomAt(v, v.scale * (g.scale / last), at(g)), false);
      last = g.scale;
    };
    pane.addEventListener("wheel", onWheel, { passive: false });
    pane.addEventListener("gesturestart", onGestureStart);
    pane.addEventListener("gesturechange", onGestureChange);
    return () => {
      pane.removeEventListener("wheel", onWheel);
      pane.removeEventListener("gesturestart", onGestureStart);
      pane.removeEventListener("gesturechange", onGestureChange);
    };
  }, [pane]);

  // Space held over the map turns any drag into a pan, as in Figma: only while focus is on the map itself or nowhere
  // (the body). Space on a focused field, button, link or terminal pane stays theirs.
  const over = useRef(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.metaKey || e.ctrlKey || e.altKey || !over.current || !live.current.on) return;
      if (e.defaultPrevented || !isMapOrNowhere(e.target) || isDialogOpen()) return;
      e.preventDefault();
      if (!e.repeat) setSpaceHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    const blur = () => setSpaceHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  useKeydown((e) => {
    if (!live.current.on || e.defaultPrevented || isTypingTarget(e.target) || isDialogOpen()) return;
    const act = matches(SHORTCUTS.zoomIn, e)
      ? () => zoomStep(1)
      : matches(SHORTCUTS.zoomOut, e)
        ? () => zoomStep(-1)
        : matches(SHORTCUTS.zoomReset, e)
          ? () => zoomTo(1)
          : matches(SHORTCUTS.zoomToFit, e)
            ? fit
            : undefined;
    if (!act) return;
    e.preventDefault();
    act();
  });

  // A drag: where it started, and whether it has moved far enough to be one.
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const [panning, setPanning] = useState(false);
  const endDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setPanning(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.moved) swallowNextClick();
  };

  const viewport: MapControls["viewport"] = {
    onPointerDown: (e) => {
      if (!live.current.on || e.button !== 0 || drag.current) return;
      const onControl = (e.target as Element).closest(NOT_EMPTY) !== null;
      if (!spaceHeld && onControl) return;
      // No text selection, no link drag, no focus moving to what was under the pointer. A press on the map itself gives it
      // the keys, as clicking the canvas does in Figma: the arrows pan from there.
      e.preventDefault();
      if (!onControl) e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture?.(e.pointerId);
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      setPanning(true);
    },
    onPointerMove: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < DRAG_PX) return;
      d.moved = true;
      d.x = e.clientX;
      d.y = e.clientY;
      setView(panBy(live.current.view, dx, dy));
    },
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
    onPointerEnter: () => {
      over.current = true;
    },
    onPointerLeave: () => {
      over.current = false;
    },
    onKeyDown: (e) => {
      // Only the map itself: a node's link or button keeps its own keys.
      if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || !live.current.on) return;
      const step = { ArrowLeft: [ARROW_PAN, 0], ArrowRight: [-ARROW_PAN, 0], ArrowUp: [0, ARROW_PAN], ArrowDown: [0, -ARROW_PAN] }[e.key];
      if (!step) return;
      e.preventDefault();
      setView(panBy(live.current.view, step[0]!, step[1]!));
    },
  };

  return { setView, zoomStep, zoomTo, fit, viewport, spaceHeld, panning };
}

/** Whether focus is on the map's viewport or on nothing (the body): where Space may become the pan key. */
function isMapOrNowhere(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  return target === document.body || target.hasAttribute("data-map-viewport");
}

/** After a drag, the click it ends with (on a node's link, say) does nothing. */
function swallowNextClick() {
  const stop = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  // A drag that ends off any element fires no click: don't eat the next real one.
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}
