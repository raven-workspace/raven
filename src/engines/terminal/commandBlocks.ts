// Which rows of a pane a finished command printed, as the pane's own renderer saw them (RAV-130). Rust reads commands
// from its shell's signed OSC 133 marks (src-tauri/src/terminal/signed_marks.rs) and tells the webview each one's
// number when it finishes; the pane sees the same marks in the bytes it draws. This pairs the two, so the pane can
// mark the output rows of a command Capture filed.
//
// The webview doesn't know a session's secret, so it can't tell Raven's marks from ones target output prints. It
// leans on how they arrive instead: a mark without a `raven_secret` is ignored; while a command is open, marks carrying
// another secret are ignored (a hostile file `cat` prints its marks inside the real command's output); and once a
// block has paired with a command Rust finished, only marks with that block's secret count. A forged block can only
// pair before then, and only within `PAIR_WINDOW_MS` of a real finish. The worst a forgery does is put the 2px mark
// beside the wrong rows: what is filed, and what Undo removes, come from Rust and the capture store, never from here.

/** One OSC 133 mark, read from the text after `133;`. */
export interface Osc133Mark {
  kind: "A" | "B" | "C" | "D";
  /** The `raven_secret` it carried; null when it carried none. */
  secret: string | null;
}

/** Reads an OSC 133 payload (`C;cmdline_url=…;raven_secret=…`); null when it isn't a prompt, input, output or end. */
export function parseOsc133(data: string): Osc133Mark | null {
  const [kind, ...options] = data.split(";");
  if (kind !== "A" && kind !== "B" && kind !== "C" && kind !== "D") return null;
  let secret: string | null = null;
  for (const option of options) {
    const eq = option.indexOf("=");
    if (eq > 0 && option.slice(0, eq) === "raven_secret") secret = option.slice(eq + 1) || null;
  }
  return { kind, secret };
}

/** A place in the pane's buffer, as its renderer keeps it: a row that moves as the buffer scrolls and reflows. */
export interface Place {
  /** The row's index in the buffer now; below 0 once it has been trimmed away. */
  readonly line: number;
  readonly col: number;
}

/** A command's output in the pane: from its `133;C` to its `133;D`. `start` is null when its `133;C` came before the
 *  pane was drawing (it was part of a redraw, which carries no marks), so its rows aren't known. */
export interface Block<P extends Place = Place> {
  secret: string;
  start: P | null;
  end: P;
}

/**
 * The output rows of a block, first to last, in buffer rows. The `133;C` comes once Enter is pressed, at the start of
 * the first output row; the `133;D` at the start of the row after the last one, or partway along the last row when the
 * output didn't end with a newline. Rows trimmed out of the buffer are left out. Empty when it printed nothing or its
 * start isn't known.
 */
export function blockRows(block: Block): { first: number; last: number } | null {
  if (!block.start) return null;
  const first = Math.max(0, block.start.line);
  const last = block.end.col > 0 ? block.end.line : block.end.line - 1;
  if (block.end.line < 0 || last < first) return null;
  return { first, last };
}

/**
 * How long apart a command's finish (from Rust) and its `133;D` (from the bytes) may arrive and still pair. They come
 * down separate paths: the finish as an event, the bytes in the next output batch, which the renderer may parse a
 * while later when the output is large. A block or finish left waiting longer than this lost its partner (the pane
 * mounted between the two) and is dropped, so the next ones pair as they should.
 */
export const PAIR_WINDOW_MS = 5000;

/**
 * Follows a pane's OSC 133 marks and pairs each block they close with the command Rust finished, in order. `paired`
 * hears each pairing; `dropped` hears each block that won't pair, so its places can be let go.
 */
export class CommandBlocks<P extends Place> {
  private open: { secret: string; start: P } | null = null;
  /** The secret of the first block that paired: from then on, the only one that counts. */
  private secret: string | null = null;
  private blocks: { block: Block<P>; at: number }[] = [];
  private finishes: { commandId: number; at: number }[] = [];

  constructor(
    private readonly paired: (commandId: number, block: Block<P>) => void,
    private readonly dropped: (place: P) => void,
    private readonly window = PAIR_WINDOW_MS,
  ) {}

  /** A mark the pane drew, with where the cursor was when it came (`place`, made only when it is kept). */
  mark(mark: Osc133Mark, place: () => P, now: number): void {
    const { kind, secret } = mark;
    if (!secret || (this.secret !== null && secret !== this.secret)) return;
    if (kind === "A") {
      // A new prompt: a command still open never got its end, as Rust reads it.
      this.closeOpen();
    } else if (kind === "C") {
      if (this.open && this.open.secret !== secret) return;
      this.closeOpen();
      this.open = { secret, start: place() };
    } else if (kind === "D") {
      if (this.open && this.open.secret !== secret) return;
      const start = this.open?.start ?? null;
      this.open = null;
      this.addBlock({ secret, start, end: place() }, now);
    }
  }

  /** Rust finished command `commandId` in this pane's session. */
  finished(commandId: number, now: number): void {
    this.prune(now);
    this.finishes.push({ commandId, at: now });
    this.pair();
  }

  /** The pane was redrawn from scratch: what it saw before pairs with nothing that comes after. */
  reset(): void {
    this.closeOpen();
    for (const { block } of this.blocks) this.drop(block);
    this.blocks = [];
    this.finishes = [];
  }

  private addBlock(block: Block<P>, now: number) {
    this.prune(now);
    this.blocks.push({ block, at: now });
    this.pair();
  }

  private pair() {
    while (this.blocks.length > 0 && this.finishes.length > 0) {
      const { block } = this.blocks.shift()!;
      const { commandId } = this.finishes.shift()!;
      this.secret ??= block.secret;
      this.paired(commandId, block);
    }
  }

  private prune(now: number) {
    const stale = (at: number) => now - at > this.window;
    for (const { block } of this.blocks.filter((b) => stale(b.at))) this.drop(block);
    this.blocks = this.blocks.filter((b) => !stale(b.at));
    this.finishes = this.finishes.filter((f) => !stale(f.at));
  }

  private closeOpen() {
    if (this.open) this.dropped(this.open.start);
    this.open = null;
  }

  private drop(block: Block<P>) {
    if (block.start) this.dropped(block.start);
    this.dropped(block.end);
  }
}
