/*
 * Where the network map's world sits in its pane (design §5.2, Pan and zoom): a scale and an offset, in pane px. The
 * first open fits; after that the view moves only when asked to: panned, zoomed around a point, stepped, or fitted.
 */

export interface View {
  scale: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The zoom range: 25 to 200%. */
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 2;
/** Fit never zooms past 100%. */
export const FIT_MAX_SCALE = 1;
/** What the zoom buttons and keys step through. */
export const ZOOM_STEPS = [0.25, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2] as const;
/** How far an arrow key pans, in pane px. */
export const ARROW_PAN = 48;
/** Room kept around the world when fitting: 32 at the sides, and the top bar and the legend's band above and below. */
const FIT_X = 32;
const FIT_TOP = 56;
const FIT_BOTTOM = 56;
/** Two steps closer than this are one (0.67 is 2/3 rounded). */
const EPSILON = 0.005;

export const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The view that shows the whole world, centred in the band between the top bar and the legend, never past 100%. */
export function fitView(world: Size, pane: Size): View {
  const room = { width: pane.width - 2 * FIT_X, height: pane.height - FIT_TOP - FIT_BOTTOM };
  if (world.width <= 0 || world.height <= 0 || room.width <= 0 || room.height <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = Math.max(MIN_SCALE, Math.min(FIT_MAX_SCALE, room.width / world.width, room.height / world.height));
  return {
    scale,
    x: Math.round(FIT_X + (room.width - world.width * scale) / 2),
    y: Math.round(FIT_TOP + (room.height - world.height * scale) / 2),
  };
}

/** `view` at `scale` (clamped to the range), keeping the world point under the pane point `at` where it is. */
export function zoomAt(view: View, scale: number, at: Point): View {
  const next = clampScale(scale);
  const k = next / view.scale;
  return { scale: next, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k };
}

/** The next zoom step in `dir` from `scale` (+1 in, -1 out), or the range's end when there is none. */
export function stepScale(scale: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > scale + EPSILON) ?? MAX_SCALE;
  return [...ZOOM_STEPS].reverse().find((s) => s < scale - EPSILON) ?? MIN_SCALE;
}

/** `view` moved by `dx`, `dy` pane px. */
export const panBy = (view: View, dx: number, dy: number): View => ({ scale: view.scale, x: view.x + dx, y: view.y + dy });

/** `view` moved so the world point `at` sits at the pane's centre, at the same scale. */
export function centreOn(view: View, at: Point, pane: Size): View {
  return { scale: view.scale, x: Math.round(pane.width / 2 - at.x * view.scale), y: Math.round(pane.height / 2 - at.y * view.scale) };
}

/** A wheel event, or as much of one as `wheelView` reads. */
export interface WheelLike {
  deltaX: number;
  deltaY: number;
  /** 0 pixels, 1 lines, 2 pages. */
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** A line of a line-mode wheel, and a page of a page-mode one, in px. */
const LINE = 16;
const PAGE = 800;
/** How fast ⌘ / Ctrl + scroll and a pinch zoom: the scale changes by e^(-delta × ZOOM_RATE). */
const ZOOM_RATE = 0.01;
/** One wheel event zooms by at most e^(±MAX_ZOOM_DELTA × ZOOM_RATE), so a mouse wheel's notch is one modest step. */
const MAX_ZOOM_DELTA = 50;

/**
 * The view after a wheel event over the pane point `at`. Two-finger scroll and the wheel pan; ⇧ turns a vertical wheel
 * sideways. ⌘ / Ctrl + scroll zooms around the pointer, and so does a trackpad pinch, which arrives as Ctrl + scroll.
 */
export function wheelView(view: View, e: WheelLike, at: Point): View {
  const unit = e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? PAGE : 1;
  const dx = e.deltaX * unit;
  const dy = e.deltaY * unit;
  if (e.ctrlKey || e.metaKey) {
    const delta = Math.max(-MAX_ZOOM_DELTA, Math.min(MAX_ZOOM_DELTA, dy));
    return zoomAt(view, view.scale * Math.exp(-delta * ZOOM_RATE), at);
  }
  if (e.shiftKey && dx === 0) return panBy(view, -dy, 0);
  return panBy(view, -dx, -dy);
}

/** The zoom level as the overlay shows it: "92%". */
export const zoomLabel = (scale: number) => `${Math.round(scale * 100)}%`;

/** Whether a stored view is one: three finite numbers, the scale in the range. */
export function isView(v: unknown): v is View {
  if (typeof v !== "object" || v === null) return false;
  const { scale, x, y } = v as Record<string, unknown>;
  return [scale, x, y].every((n) => typeof n === "number" && Number.isFinite(n)) && (scale as number) >= MIN_SCALE && (scale as number) <= MAX_SCALE;
}
