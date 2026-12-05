import { describe, expect, it } from "vitest";
import { centreOn, fitView, isView, panBy, stepScale, wheelView, zoomAt, zoomLabel, ZOOM_STEPS, type View } from "../../../engines/network/view";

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

describe("zoomAt", () => {
  const v: View = { scale: 1, x: 100, y: 50 };

  it("keeps the world point under the pointer where it is", () => {
    const at = { x: 400, y: 300 };
    const world = { x: (at.x - v.x) / v.scale, y: (at.y - v.y) / v.scale };
    const z = zoomAt(v, 2, at);
    expect(z.scale).toBe(2);
    expect(world.x * z.scale + z.x).toBeCloseTo(at.x);
    expect(world.y * z.scale + z.y).toBeCloseTo(at.y);
  });

  it("stays in the range, 25 to 200%", () => {
    expect(zoomAt(v, 9, { x: 0, y: 0 }).scale).toBe(2);
    expect(zoomAt(v, 0.01, { x: 0, y: 0 }).scale).toBe(0.25);
  });
});

describe("stepScale", () => {
  it("steps through 25, 50, 67, 80, 100, 125, 150, 200%", () => {
    const up: number[] = [];
    for (let s = 0.25; s < 2; s = stepScale(s, 1)) up.push(s);
    expect([...up, 2]).toEqual([...ZOOM_STEPS]);
    const down: number[] = [];
    for (let s = 2; s > 0.25; s = stepScale(s, -1)) down.push(s);
    expect([...down, 0.25]).toEqual([...ZOOM_STEPS].reverse());
  });

  it("from between two steps, goes to the next one either way", () => {
    expect(stepScale(0.92, 1)).toBe(1);
    expect(stepScale(0.92, -1)).toBe(0.8);
    // 66.7% (a pinch) is the 67% step: the next ones are 80 and 50.
    expect(stepScale(2 / 3, 1)).toBe(0.8);
    expect(stepScale(2 / 3, -1)).toBe(0.5);
  });

  it("stops at the ends", () => {
    expect(stepScale(2, 1)).toBe(2);
    expect(stepScale(0.25, -1)).toBe(0.25);
  });
});

describe("panBy and centreOn", () => {
  it("pans by pane px at any scale", () => {
    expect(panBy({ scale: 0.5, x: 10, y: 20 }, 48, -48)).toEqual({ scale: 0.5, x: 58, y: -28 });
  });

  it("puts the world point at the pane's centre, whatever the world's size", () => {
    const pane = { width: 1000, height: 800 };
    expect(centreOn({ scale: 0.5, x: 32, y: 300 }, { x: 20000, y: 100 }, pane)).toEqual({ scale: 0.5, x: 500 - 10000, y: 400 - 50 });
  });
});

describe("wheelView", () => {
  const v: View = { scale: 1, x: 0, y: 0 };
  const wheel = (over: Partial<Parameters<typeof wheelView>[1]>) => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...over });
  const at = { x: 200, y: 100 };

  it("two-finger scroll and the wheel pan, the map following the fingers", () => {
    expect(wheelView(v, wheel({ deltaX: 10, deltaY: 30 }), at)).toEqual({ scale: 1, x: -10, y: -30 });
  });

  it("⇧ + wheel pans sideways", () => {
    expect(wheelView(v, wheel({ deltaY: 30, shiftKey: true }), at)).toEqual({ scale: 1, x: -30, y: 0 });
  });

  it("a line-mode wheel moves 16px a line", () => {
    expect(wheelView(v, wheel({ deltaY: 3, deltaMode: 1 }), at).y).toBe(-48);
  });

  it("⌘ / Ctrl + scroll, and a pinch, zoom around the pointer: up zooms out, down zooms in", () => {
    const out = wheelView(v, wheel({ deltaY: 20, ctrlKey: true }), at);
    expect(out.scale).toBeCloseTo(Math.exp(-0.2));
    expect(out.x).toBeCloseTo(at.x - at.x * out.scale);
    expect(wheelView(v, wheel({ deltaY: -20, metaKey: true }), at).scale).toBeCloseTo(Math.exp(0.2));
  });

  it("a mouse wheel's notch is one modest zoom, and never past the range", () => {
    expect(wheelView(v, wheel({ deltaY: -100, ctrlKey: true }), at).scale).toBeCloseTo(Math.exp(0.5));
    expect(wheelView({ scale: 2, x: 0, y: 0 }, wheel({ deltaY: -100, ctrlKey: true }), at).scale).toBe(2);
  });
});

describe("zoomLabel and isView", () => {
  it("shows a whole percent", () => {
    expect(zoomLabel(0.92)).toBe("92%");
    expect(zoomLabel(2 / 3)).toBe("67%");
  });

  it("accepts only a view in the range", () => {
    expect(isView({ scale: 1, x: 0, y: 0 })).toBe(true);
    expect(isView({ scale: 3, x: 0, y: 0 })).toBe(false);
    expect(isView({ scale: 1, x: Number.NaN, y: 0 })).toBe(false);
    expect(isView(null)).toBe(false);
  });
});
