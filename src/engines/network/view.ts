/*
 * Where the network map's world sits in its pane (design §5.2, Pan and zoom): a scale and an offset. Until pan and zoom
 * land the map always fits; a link in centres its host as far as the fitted map allows.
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

/** Fit never zooms past 100%, nor out past 25%. */
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 1;
/** Room kept around the world when fitting: 32 at the sides, and the top bar and the legend's band above and below. */
const FIT_X = 32;
const FIT_TOP = 56;
const FIT_BOTTOM = 56;

/** The view that shows the whole world, centred in the band between the top bar and the legend. */
export function fitView(world: Size, pane: Size): View {
  const room = { width: pane.width - 2 * FIT_X, height: pane.height - FIT_TOP - FIT_BOTTOM };
  if (world.width <= 0 || world.height <= 0 || room.width <= 0 || room.height <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, room.width / world.width, room.height / world.height));
  return {
    scale,
    x: Math.round(FIT_X + (room.width - world.width * scale) / 2),
    y: Math.round(FIT_TOP + (room.height - world.height * scale) / 2),
  };
}

/**
 * `view` moved so the world point `at` sits at the pane's centre, as far as the world allows: along an axis where the
 * world fits in the pane the view stays put, and elsewhere the world never leaves a gap at either edge.
 */
export function centreOn(view: View, at: { x: number; y: number }, world: Size, pane: Size): View {
  const axis = (pos: number, size: number, paneSize: number, current: number) => {
    const scaled = size * view.scale;
    if (scaled <= paneSize) return current;
    const want = paneSize / 2 - pos * view.scale;
    return Math.round(Math.min(0, Math.max(paneSize - scaled, want)));
  };
  return {
    scale: view.scale,
    x: axis(at.x, world.width, pane.width, view.x),
    y: axis(at.y, world.height, pane.height, view.y),
  };
}
