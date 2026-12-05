// The colours one terminal cell is drawn in, for the Screenshot pane fallback (design spec §2.3) that draws a pane from
// xterm.js's buffer when no WebGL canvas holds it.

/** What a cell says about its colours, as xterm.js's `IBufferCell` reads it. */
export interface CellColourLike {
  isFgRGB(): boolean;
  isBgRGB(): boolean;
  isFgPalette(): boolean;
  isBgPalette(): boolean;
  getFgColor(): number;
  getBgColor(): number;
  isInverse(): number;
  isInvisible(): number;
}

/** The theme's default colours and its 16 ANSI colours, in xterm.js's order (black, red, … brightWhite). */
export interface CellPalette {
  foreground: string;
  background: string;
  ansi: readonly string[];
}

const hex = (n: number) => n.toString(16).padStart(2, "0");
const rgb = (r: number, g: number, b: number) => `#${hex(r)}${hex(g)}${hex(b)}`;

/** The steps of xterm's 6 × 6 × 6 colour cube (indices 16–231). */
const CUBE = [0, 95, 135, 175, 215, 255];

/** One of the 256 palette colours: the theme's 16, then the colour cube, then the 24 greys, as xterm.js builds them. */
export function paletteColour(index: number, ansi: readonly string[]): string {
  if (index < 16) return ansi[index] ?? "#000000";
  if (index < 232) {
    const i = index - 16;
    return rgb(CUBE[Math.floor(i / 36) % 6]!, CUBE[Math.floor(i / 6) % 6]!, CUBE[i % 6]!);
  }
  const grey = 8 + (index - 232) * 10;
  return rgb(grey, grey, grey);
}

const fromRgb = (n: number) => rgb((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);

/**
 * The cell's foreground and background as CSS colours: a 24-bit colour as it is, a palette index through the theme, and
 * the default from the theme; inverse swaps the two, and invisible text takes the background's colour.
 */
export function cellColours(cell: CellColourLike, palette: CellPalette): { fg: string; bg: string } {
  let fg = cell.isFgRGB()
    ? fromRgb(cell.getFgColor())
    : cell.isFgPalette()
      ? paletteColour(cell.getFgColor(), palette.ansi)
      : palette.foreground;
  let bg = cell.isBgRGB()
    ? fromRgb(cell.getBgColor())
    : cell.isBgPalette()
      ? paletteColour(cell.getBgColor(), palette.ansi)
      : palette.background;
  if (cell.isInverse()) [fg, bg] = [bg, fg];
  if (cell.isInvisible()) fg = bg;
  return { fg, bg };
}
