import type { IBuffer } from "@xterm/xterm";

// Proof drawn off screen (design spec §2.3, RAV-308): when no pane draws a flag's session, its screenshot is drawn from
// the session's buffer, at the rows that hold the flag, as `tmux capture-pane` reads a pane whether or not it shows.

/**
 * The first buffer row of the view a proof screenshot of `value` shows, `rows` tall: the active screen when its latest
 * printing is there, as a pane scrolled to the bottom shows it; else the view that ends on the row its latest printing
 * ends on, from scrollback, as the screen looked when it printed. A flag wider than the screen wraps over rows, and is
 * found across them, inside a logical line however many rows it takes (a page of minified HTML). Null when the buffer
 * no longer holds it (it scrolled out, or a wipe dropped it).
 */
export function flagViewTop(buffer: IBuffer, rows: number, value: string): number | null {
  if (!value) return null;
  let end = buffer.length - 1;
  while (end >= 0) {
    // The logical line ending at `end`: back to its first row, the one not wrapped from the row above.
    let start = end;
    while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
    const parts: string[] = [];
    for (let y = start; y <= end; y++) parts.push(buffer.getLine(y)?.translateToString(y === end) ?? "");
    const at = parts.join("").lastIndexOf(value);
    if (at >= 0) {
      const first = start + rowAt(parts, at);
      const last = start + rowAt(parts, at + value.length - 1);
      if (first >= buffer.baseY) return buffer.baseY;
      return Math.min(first, Math.max(0, last - rows + 1));
    }
    end = start - 1;
  }
  return null;
}

/** Which of a logical line's rows holds character `index` of their joined text. */
function rowAt(parts: readonly string[], index: number): number {
  let seen = 0;
  for (let i = 0; i < parts.length; i++) {
    seen += parts[i].length;
    if (index < seen) return i;
  }
  return parts.length - 1;
}
