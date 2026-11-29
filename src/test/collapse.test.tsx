import { act, render, screen } from "@testing-library/react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no Web Animations API, and Collapse decides at import whether exits can animate, so `animate` is faked
// before it loads. Each call is recorded and finishes when the test says so.
const h = vi.hoisted(() => {
  const calls: { keyframes: Keyframe[]; options: KeyframeAnimationOptions; anim: { onfinish: (() => void) | null; cancel: () => void } }[] = [];
  const original = Element.prototype.animate;
  Element.prototype.animate = function (keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const anim = { onfinish: null as (() => void) | null, cancel: () => {} };
    calls.push({ keyframes, options, anim });
    return anim as unknown as Animation;
  } as typeof Element.prototype.animate;
  return { calls, original };
});

import { Collapse } from "../ui/Collapse";
import { FADE_MS } from "../ui/motion";

function reduceMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
}

const panel = (open: boolean, fadeClose?: boolean) => (
  <Collapse open={open} fadeClose={fadeClose}>
    <p>Panel</p>
  </Collapse>
);

beforeEach(() => {
  h.calls.length = 0;
});

afterAll(() => {
  Element.prototype.animate = h.original;
  vi.unstubAllGlobals();
});

describe("Collapse under reduced motion", () => {
  it("fades in on open and closes at once by default", () => {
    reduceMotion(true);
    const { rerender } = render(panel(false));
    rerender(panel(true));
    expect(h.calls.at(-1)!.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    rerender(panel(false));
    expect(screen.queryByText("Panel")).toBeNull();
  });

  it("with fadeClose, fades out over 120ms before it unmounts (design spec §3.3)", () => {
    reduceMotion(true);
    const { rerender } = render(panel(false, true));
    rerender(panel(true, true));
    h.calls.at(-1)!.anim.onfinish?.();
    rerender(panel(false, true));
    const close = h.calls.at(-1)!;
    expect(close.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(close.options).toMatchObject({ duration: FADE_MS, fill: "forwards" });
    // Still there, inert, while it fades.
    expect(screen.getByText("Panel").parentElement).toHaveProperty("inert", true);
    act(() => close.anim.onfinish?.());
    expect(screen.queryByText("Panel")).toBeNull();
  });
});
