import type { IBuffer } from "@xterm/xterm";

/**
 * A terminal's rows as plain text, read the way Rust reads libghostty-vt's (`Screen::active_rows` and
 * `Screen::all_rows` in src-tauri/src/terminal/mod.rs): each cell's text in turn, a blank cell as a space and a wide
 * character's spacer as nothing, trailing spaces trimmed, and a soft wrap kept as a row break. The emulator check
 * (RAV-72) compares the two, in CI over the recorded corpus and, behind a developer setting, at runtime.
 *
 * This module imports nothing at runtime, so Node runs it as it is for the CI check (scripts/xterm-screen.ts).
 */

function rowText(buffer: IBuffer, y: number): string {
  return (buffer.getLine(y)?.translateToString(true) ?? "").replace(/ +$/, "");
}

/** The active screen, the rows the cursor can reach, top first. Scrolling the view back doesn't change it. */
export function activeRows(buffer: IBuffer, rows: number): string[] {
  return Array.from({ length: rows }, (_, i) => rowText(buffer, buffer.baseY + i));
}

/** The rows the view shows now, top first: the active screen, or the scrollback it is scrolled back to. */
export function viewportRows(buffer: IBuffer, rows: number): string[] {
  return rowsFrom(buffer, buffer.viewportY, rows);
}

/** `rows` rows from row `top`, top first: what a view starting there shows (a proof drawn off screen, RAV-308). */
export function rowsFrom(buffer: IBuffer, top: number, rows: number): string[] {
  return Array.from({ length: rows }, (_, i) => rowText(buffer, top + i));
}

/** Every row, scrollback first and then the active screen. */
export function allRows(buffer: IBuffer): string[] {
  return Array.from({ length: buffer.length }, (_, y) => rowText(buffer, y));
}

/** A row the two emulators read differently. A row one of them doesn't have reads as `null`. */
export interface RowDifference {
  row: number;
  libghosttyVt: string | null;
  xterm: string | null;
}

/**
 * The characters the two are accepted to read differently (RAV-372, docs/specs/terminal.md §6, SR-3): libghostty-vt
 * prints DEL (0x7F) in plain output and U+FEFF, so captured text keeps them, and xterm.js drops both. Rows are compared
 * without them, as `src-tauri/tests/emulator_corpus.rs` compares them, and nothing else is ignored.
 */
const ACCEPTED = /[\u007f\ufeff]/g;

function compared(row: string | null) {
  return row?.replace(ACCEPTED, "") ?? null;
}

/** Each row where `libghosttyVt` and `xterm` differ, top first, beyond the accepted DEL and U+FEFF. */
export function rowDifferences(libghosttyVt: readonly string[], xterm: readonly string[]): RowDifference[] {
  const differences: RowDifference[] = [];
  for (let row = 0; row < Math.max(libghosttyVt.length, xterm.length); row++) {
    const a = libghosttyVt[row] ?? null;
    const b = xterm[row] ?? null;
    if (compared(a) !== compared(b)) differences.push({ row, libghosttyVt: a, xterm: b });
  }
  return differences;
}
