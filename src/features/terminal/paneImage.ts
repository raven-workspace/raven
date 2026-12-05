import type { IBufferCell, Terminal } from "@xterm/xterm";
import { cellColours, type CellPalette } from "../../engines/terminal/cellColours";
import { TERMINAL_ROW_PX, TERMINAL_THEME } from "./terminalOptions";

/** How long a screenshot waits for xterm.js to draw the pane again before it draws the pane from the buffer itself. */
export const RENDER_WAIT_MS = 500;

const T = TERMINAL_THEME;
const PALETTE: CellPalette = {
  foreground: T.foreground,
  background: T.background,
  ansi: [
    T.black, T.red, T.green, T.yellow, T.blue, T.magenta, T.cyan, T.white,
    T.brightBlack, T.brightRed, T.brightGreen, T.brightYellow, T.brightBlue, T.brightMagenta, T.brightCyan, T.brightWhite,
  ],
};

/**
 * The pane as it looks now, as a PNG (Screenshot pane, design spec §2.3): what xterm.js's canvas shows, at the screen's
 * own pixels. The WebGL renderer keeps no picture between frames, so the pane is drawn once more and copied in that
 * same frame. With no canvas (xterm.js's DOM renderer, when there is no WebGL2), or a pane that isn't drawing (hidden),
 * the visible rows are drawn from the buffer instead, in the terminal's font and colours.
 */
export async function paneImage(term: Terminal, screen: HTMLElement): Promise<Blob> {
  const canvas = (await drawnCanvas(term, screen)) ?? bufferCanvas(term);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't make an image of the pane"))), "image/png"),
  );
}

/** The renderer's canvases, copied onto one in the frame xterm.js next draws; null when it has none or doesn't draw. */
function drawnCanvas(term: Terminal, screen: HTMLElement): Promise<HTMLCanvasElement | null> {
  const layers = Array.from(screen.querySelectorAll<HTMLCanvasElement>(".xterm-screen canvas")).filter((c) => c.width > 0 && c.height > 0);
  const first = layers[0];
  if (!first) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (canvas: HTMLCanvasElement | null) => {
      clearTimeout(timer);
      rendered.dispose();
      resolve(canvas);
    };
    const timer = setTimeout(() => done(null), RENDER_WAIT_MS);
    const rendered = term.onRender(() => {
      const out = document.createElement("canvas");
      out.width = first.width;
      out.height = first.height;
      const ctx = out.getContext("2d");
      if (!ctx) return done(null);
      ctx.fillStyle = PALETTE.background;
      ctx.fillRect(0, 0, out.width, out.height);
      for (const layer of layers) ctx.drawImage(layer, 0, 0);
      done(out);
    });
    term.refresh(0, term.rows - 1);
  });
}

/** The visible rows drawn from the buffer: each cell's background, then its text, on the terminal's row grid. */
function bufferCanvas(term: Terminal): HTMLCanvasElement {
  const dpr = window.devicePixelRatio || 1;
  const size = term.options.fontSize ?? 13;
  const family = term.options.fontFamily ?? "monospace";
  const out = document.createElement("canvas");
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Couldn't make an image of the pane");
  ctx.font = `${size}px ${family}`;
  const cellW = ctx.measureText("W").width || size * 0.6;
  out.width = Math.ceil(term.cols * cellW * dpr);
  out.height = Math.ceil(term.rows * TERMINAL_ROW_PX * dpr);
  // Sizing the canvas resets its context.
  ctx.scale(dpr, dpr);
  ctx.fillStyle = PALETTE.background;
  ctx.fillRect(0, 0, term.cols * cellW, term.rows * TERMINAL_ROW_PX);
  ctx.textBaseline = "middle";
  const buffer = term.buffer.active;
  let cell: IBufferCell | undefined;
  for (let y = 0; y < term.rows; y++) {
    const line = buffer.getLine(buffer.viewportY + y);
    if (!line) continue;
    for (let x = 0; x < term.cols; x++) {
      cell = line.getCell(x, cell);
      if (!cell || cell.getWidth() === 0) continue;
      const { fg, bg } = cellColours(cell, PALETTE);
      const left = x * cellW;
      const top = y * TERMINAL_ROW_PX;
      if (bg !== PALETTE.background) {
        ctx.fillStyle = bg;
        ctx.fillRect(left, top, cellW * cell.getWidth(), TERMINAL_ROW_PX);
      }
      const chars = cell.getChars();
      if (!chars.trim()) continue;
      ctx.font = `${cell.isBold() ? "bold " : ""}${cell.isItalic() ? "italic " : ""}${size}px ${family}`;
      ctx.fillStyle = fg;
      ctx.fillText(chars, left, top + TERMINAL_ROW_PX / 2);
    }
  }
  return out;
}
