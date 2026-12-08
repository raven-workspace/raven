import { describe, expect, it } from "vitest";
import { chipPlace } from "../../../features/terminal/ArsenalSuggestion/ArsenalSuggestion";

// 20px rows, as the terminal draws them (design spec §2.4); the chip takes 36px with its 4px margins.
const pane = (rows: number) => ({ width: 8, height: 20, cols: 80, rows });

describe("chipPlace (design spec §2.3)", () => {
  it("sits under the prompt when it fits there", () => {
    expect(chipPlace(3, pane(18))).toBe(80);
  });

  it("sits over the rows above a prompt on the pane's last rows", () => {
    expect(chipPlace(17, pane(18))).toBe(17 * 20 - 36);
    expect(chipPlace(16, pane(18))).toBe(16 * 20 - 36);
  });

  it("never leaves the pane when neither side fits it", () => {
    // Two rows. The prompt on the first: 20px under it and none above, so under it, kept inside.
    expect(chipPlace(0, pane(2))).toBe(4);
    // The prompt on the second: 20px above it and none under, so over it, from the pane's top.
    expect(chipPlace(1, pane(2))).toBe(0);
    // One row: the pane is shorter than the chip, so it shows from the top.
    expect(chipPlace(0, pane(1))).toBe(0);
    // Three rows, the prompt in the middle: 20px on each side, so under it, kept inside.
    expect(chipPlace(1, pane(3))).toBe(24);
  });
});
