import { describe, expect, it } from "vitest";
import { cellColours, paletteColour, type CellColourLike, type CellPalette } from "../../../engines/terminal/cellColours";

const ANSI = Array.from({ length: 16 }, (_, i) => `#0000${i.toString(16).padStart(2, "0")}`);
const PALETTE: CellPalette = { foreground: "#e8e8e8", background: "#000000", ansi: ANSI };

type Colour = { mode: "default" } | { mode: "palette"; index: number } | { mode: "rgb"; value: number };

function cell(fg: Colour, bg: Colour, flags: { inverse?: boolean; invisible?: boolean } = {}): CellColourLike {
  return {
    isFgRGB: () => fg.mode === "rgb",
    isBgRGB: () => bg.mode === "rgb",
    isFgPalette: () => fg.mode === "palette",
    isBgPalette: () => bg.mode === "palette",
    getFgColor: () => (fg.mode === "rgb" ? fg.value : fg.mode === "palette" ? fg.index : -1),
    getBgColor: () => (bg.mode === "rgb" ? bg.value : bg.mode === "palette" ? bg.index : -1),
    isInverse: () => (flags.inverse ? 1 : 0),
    isInvisible: () => (flags.invisible ? 1 : 0),
  };
}

const DEFAULT: Colour = { mode: "default" };

describe("a terminal cell's colours, for a pane drawn from its buffer (design spec §2.3)", () => {
  it("takes the theme's defaults", () => {
    expect(cellColours(cell(DEFAULT, DEFAULT), PALETTE)).toEqual({ fg: "#e8e8e8", bg: "#000000" });
  });

  it("reads a palette index through the theme's 16, and a 24-bit colour as it is", () => {
    expect(cellColours(cell({ mode: "palette", index: 1 }, { mode: "rgb", value: 0x123456 }), PALETTE)).toEqual({ fg: ANSI[1], bg: "#123456" });
  });

  it("swaps the two for inverse, and hides invisible text in the background", () => {
    expect(cellColours(cell({ mode: "palette", index: 2 }, DEFAULT, { inverse: true }), PALETTE)).toEqual({ fg: "#000000", bg: ANSI[2] });
    expect(cellColours(cell(DEFAULT, { mode: "palette", index: 4 }, { invisible: true }), PALETTE)).toEqual({ fg: ANSI[4], bg: ANSI[4] });
  });

  it("builds the 256-colour cube and greys as xterm does", () => {
    expect(paletteColour(16, ANSI)).toBe("#000000");
    expect(paletteColour(196, ANSI)).toBe("#ff0000");
    expect(paletteColour(231, ANSI)).toBe("#ffffff");
    expect(paletteColour(232, ANSI)).toBe("#080808");
    expect(paletteColour(255, ANSI)).toBe("#eeeeee");
  });
});
