import type { IBuffer } from "@xterm/xterm";

// Proof drawn off screen (design spec §2.3, RAV-308): when no pane draws a flag's session, its screenshot is drawn from
// the session's buffer, at the rows that hold the flag, as `tmux capture-pane` reads a pane whether or not it shows.

/**
 * The first buffer row of the view a proof screenshot of `value` shows, `rows` tall: the active screen when its latest
 * printing is there, as a pane scrolled to the bottom shows it; else the view that ends on the row it ends on, from
 * scrollback, as the screen looked when it printed. A flag wider than the screen wraps over rows, and is found across
 * them. Null when the buffer no longer holds it (it scrolled out, or a wipe dropped it).
 */
export function flagViewTop(buffer: IBuffer, rows: number, value: string): number | null {
  if (!value) return null;
  let end = buffer.length - 1;
  while (end >= 0) {
    // The logical line ending at `end`: back to its first row, the one not wrapped from the row above.
    let start = end;
    while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
    let text = "";
    for (let y = start; y <= end; y++) text += buffer.getLine(y)?.translateToString(y === end) ?? "";
    if (text.includes(value)) {
      if (start >= buffer.baseY) return buffer.baseY;
      return Math.min(start, Math.max(0, end - rows + 1));
    }
    end = start - 1;
  }
  return null;
}

/** The rows from `top`, `rows` of them, as plain text, one per line, trailing spaces trimmed: what the picture shows. */
export function rowsFrom(buffer: IBuffer, top: number, rows: number): string {
  return Array.from({ length: rows }, (_, i) => (buffer.getLine(top + i)?.translateToString(true) ?? "").replace(/ +$/, "")).join("\n");
}
