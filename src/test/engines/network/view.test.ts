import { describe, expect, it } from "vitest";
import { centreOn, fitView } from "../../../engines/network/view";

describe("fitView", () => {
  it("never zooms past 100%, and centres a small world in the band under the top bar", () => {
    expect(fitView({ width: 400, height: 200 }, { width: 1000, height: 800 })).toEqual({ scale: 1, x: 300, y: 300 });
  });

  it("scales a large world down to fit, 32 at the sides", () => {
    const v = fitView({ width: 1872, height: 400 }, { width: 1000, height: 800 });
    expect(v.scale).toBe(0.5);
    expect(v.x).toBe(32);
  });

  it("stops at 25%", () => {
    expect(fitView({ width: 40000, height: 400 }, { width: 1000, height: 800 }).scale).toBe(0.25);
  });

  it("with no room or nothing to show, the identity", () => {
    expect(fitView({ width: 400, height: 200 }, { width: 0, height: 0 })).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe("centreOn", () => {
  const pane = { width: 1000, height: 800 };

  it("keeps the view where the fitted world already fits", () => {
    const v = { scale: 1, x: 300, y: 300 };
    expect(centreOn(v, { x: 10, y: 10 }, { width: 400, height: 200 }, pane)).toEqual(v);
  });

  it("centres the point along an axis the world overflows, without leaving a gap", () => {
    const world = { width: 40000, height: 200 };
    const v = { scale: 0.25, x: 32, y: 300 };
    expect(centreOn(v, { x: 20000, y: 0 }, world, pane)).toEqual({ scale: 0.25, x: 500 - 5000, y: 300 });
    // Near the start: clamped so the world's left edge stays at the pane's.
    expect(centreOn(v, { x: 100, y: 0 }, world, pane).x).toBe(0);
    // Near the end: clamped so its right edge stays at the pane's.
    expect(centreOn(v, { x: 39990, y: 0 }, world, pane).x).toBe(1000 - 10000);
  });
});
