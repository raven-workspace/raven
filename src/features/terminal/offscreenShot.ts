import { Terminal } from "@xterm/xterm";
import { flagViewTop } from "../../engines/terminal/flagView";
import { rowsFrom } from "../../engines/terminal/screenRows";
import { api } from "../../lib/api";
import { bufferImage } from "./paneImage";
import type { PaneShot } from "./paneShots";
import { TERMINAL_OPTIONS } from "./terminalOptions";

/**
 * A proof screenshot of a session no pane draws (design spec §2.3, RAV-308): Rust's redraw of its screen and
 * scrollback is played into a terminal that is never opened, and the rows holding `flag` are drawn from its buffer,
 * from scrollback if they have scrolled, as `tmux capture-pane` reads a pane whether or not it shows. The pane
 * attached, if any, keeps its output. Null when the session has no screen, or its buffer no longer holds the flag.
 * Rejects when the redraw can't be read (a lock) or the picture can't be made.
 */
export async function shootOffscreen(sessionId: string, flag: string): Promise<PaneShot | null> {
  const snapshot = await api.terminalSnapshot(sessionId);
  if (!snapshot) return null;
  const term = new Terminal({
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollback: TERMINAL_OPTIONS.scrollback,
    allowProposedApi: true,
  });
  try {
    await new Promise<void>((resolve) => term.write(Uint8Array.from(atob(snapshot.vtBase64), (c) => c.charCodeAt(0)), resolve));
    const buffer = term.buffer.active;
    const top = flagViewTop(buffer, snapshot.rows, flag);
    if (top === null) return null;
    const text = rowsFrom(buffer, top, snapshot.rows).join("\n");
    return { png: await bufferImage(buffer, top, snapshot.cols, snapshot.rows), text };
  } finally {
    term.dispose();
  }
}

