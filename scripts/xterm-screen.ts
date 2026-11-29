// The xterm.js half of the emulator check (RAV-72, docs/adr/0003): plays the bytes on stdin through a headless
// xterm.js with the session renderer's own options, and prints every row (scrollback, then the screen) as a JSON
// array of strings, read as `src/engines/terminal/screenRows.ts` reads them. src-tauri/tests/emulator_corpus.rs runs
// it for each recording and holds the rows to libghostty-vt's.
//
//   node --experimental-strip-types --no-warnings scripts/xterm-screen.ts <cols> <rows> < recording.raw
import { readFileSync } from "node:fs";
import headless from "@xterm/headless";
import { allRows } from "../src/engines/terminal/screenRows.ts";
import { TERMINAL_OPTIONS } from "../src/features/terminal/terminalOptions.ts";

const [cols, rows] = process.argv.slice(2).map(Number);
if (!(cols > 0 && rows > 0)) {
  console.error("usage: xterm-screen.ts <cols> <rows> < recording");
  process.exit(2);
}

// Only the options xterm.js's parser and buffer read: the rest are for drawing, which headless doesn't do.
const term = new headless.Terminal({
  cols,
  rows,
  scrollback: TERMINAL_OPTIONS.scrollback,
  macOptionIsMeta: TERMINAL_OPTIONS.macOptionIsMeta,
  allowProposedApi: true,
});
const bytes = new Uint8Array(readFileSync(0));
term.write(bytes, () => {
  process.stdout.write(JSON.stringify(allRows(term.buffer.active)));
  term.dispose();
});
