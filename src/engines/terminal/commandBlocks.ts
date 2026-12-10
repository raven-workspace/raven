// Which rows of a pane a finished command printed (RAV-130). Target output is hostile (SR-2) and can print OSC 133
// marks of its own. So Rust says where each finished command's signed marks are, as byte offsets into the output it
// sent the pane after its redraw (`Shown`, src-tauri/src/terminal/session.rs), and the pane marks only the rows between
// the two Rust named. The pane notes where its cursor was only at marks carrying the session's secret, which attaching
// gives it (`isSignedMark`): a forged mark is never kept, so no number of them can place, move, end or crowd out a
// command's marks.

/** Rust's `MAX_OSC_BYTES` (signed_marks.rs): a longer OSC is skipped to its end, there and here. */
const MAX_OSC_BYTES = 256 * 1024;
const decoder = new TextDecoder();

/** One OSC 133 in the output: its text after `133;`, and where it ends (null in a redraw, which Rust names nothing in). */
export interface OscMark {
  data: string;
  end: number | null;
}

/**
 * Finds the OSC 133 sequences in a pane's output, with where each ends, read exactly as Rust's `SignedMarks` reads them
 * (signed_marks.rs): an OSC ends at BEL, just past it, or at ESC, before it; CAN and SUB cancel it; one longer than
 * `MAX_OSC_BYTES` is skipped. So an offset here is the offset Rust gives for the same mark.
 */
export class Osc133Scanner {
  private state: "ground" | "escape" | "osc" | "too-long" = "ground";
  private osc: number[] = [];

  /** Reads the next bytes; `base` is the offset of their first byte, or null for a redraw. */
  feed(bytes: Uint8Array, base: number | null): OscMark[] {
    const marks: OscMark[] = [];
    const finish = (end: number) => {
      const body = this.osc;
      this.osc = [];
      // "133;" is 0x31 0x33 0x33 0x3b.
      if (body.length < 4 || body[0] !== 0x31 || body[1] !== 0x33 || body[2] !== 0x33 || body[3] !== 0x3b) return;
      marks.push({ data: decoder.decode(new Uint8Array(body.slice(4))), end: base === null ? null : base + end });
    };
    for (let at = 0; at < bytes.length; at++) {
      const byte = bytes[at]!;
      if (byte === 0x18 || byte === 0x1a) {
        this.state = "ground";
      } else if (this.state === "osc" && byte === 0x1b) {
        finish(at);
        this.state = "escape";
      } else if (this.state === "osc" && byte === 0x07) {
        finish(at + 1);
        this.state = "ground";
      } else if (this.state === "osc" && this.osc.length >= MAX_OSC_BYTES) {
        this.osc = [];
        this.state = "too-long";
      } else if (this.state === "osc") {
        this.osc.push(byte);
      } else if (this.state === "too-long") {
        if (byte === 0x1b) this.state = "escape";
        else if (byte === 0x07) this.state = "ground";
      } else if (this.state === "escape" && byte === 0x5d) {
        this.osc = [];
        this.state = "osc";
      } else {
        this.state = byte === 0x1b ? "escape" : "ground";
      }
    }
    return marks;
  }
}

/**
 * Whether an OSC 133's text (after `133;`) is a `133;C` or `133;D` signed with `secret`, read as Rust's
 * `SignedMarks::finish` reads it: its `raven_secret` option given once and equal to the secret. A `133;D`'s first field
 * is its exit code, never an option.
 */
export function isSignedMark(data: string, secret: string): boolean {
  const step = signedStep(data, secret);
  return step === "C" || step === "D";
}

/**
 * Which step of Raven's own integration an OSC 133's text (after `133;`) is, `A` to `D`, or `P` for the right-hand
 * prompt's start (`133;P;k=r`, the prompt kind kitty's, WezTerm's and Ghostty's marks use for it, RAV-353), or null
 * when it isn't one signed with `secret`: its `raven_secret` option given once and equal to the secret. A `133;D`'s
 * first field is its exit code, never an option. Rust's `SignedMarks` reads only `A` to `D`: `P` is the pane's alone.
 */
export function signedStep(data: string, secret: string): "A" | "B" | "C" | "D" | "P" | null {
  const [step, ...fields] = data.split(";");
  if (step !== "A" && step !== "B" && step !== "C" && step !== "D" && step !== "P") return null;
  const options = step === "D" ? fields.slice(1) : fields;
  if (step === "P" && (options.filter((o) => o.startsWith("k=")).length !== 1 || !options.includes("k=r"))) return null;
  const secrets = options.filter((o) => o.startsWith("raven_secret=")).map((o) => o.slice("raven_secret=".length));
  return secrets.length === 1 && secrets[0] === secret && secret !== "" ? step : null;
}

/** A place in the pane's buffer, as its renderer keeps it: a row that moves as the buffer scrolls and reflows. */
export interface Place {
  /** The row's index in the buffer now; below 0 once it has been trimmed away. */
  readonly line: number;
  readonly col: number;
}

/** A command's output in the pane: from its `133;C` to its `133;D`. `start` is null when its `133;C` came before the
 *  pane's redraw (which carries no marks), so its rows aren't known. */
export interface Block<P extends Place = Place> {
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

/** A command Rust finished, with where its signed marks end in the pane's output. */
export interface ShownFinish {
  commandId: number;
  outputStart: number | null;
  outputEnd: number;
}

/**
 * Places kept for signed marks Rust hasn't named yet; the oldest go past this. Only Raven's own marks get a place, two
 * per command, and each command's are let go once Rust names it, so this is only a far-off safety limit.
 */
export const PLACES_KEPT = 256;
/** Finishes kept waiting for the pane to draw their marks; the oldest go past this. */
export const FINISHES_KEPT = 64;

/**
 * Pairs the commands Rust finished with the places the pane drew their signed marks at, by offset. A finish waits for
 * its `133;D` to be drawn, and a place for Rust to name it, whichever comes first. `paired` hears each command's block;
 * `dropped` hears each place nothing will name, so it can be let go.
 */
export class ShownBlocks<P extends Place> {
  private places = new Map<number, P>();
  private finishes: ShownFinish[] = [];

  constructor(
    private readonly paired: (commandId: number, block: Block<P>) => void,
    private readonly dropped: (place: P) => void,
  ) {}

  /** The pane drew an OSC 133 ending at `end` with its cursor at `place`. */
  place(end: number, place: P): void {
    const was = this.places.get(end);
    if (was) this.dropped(was);
    this.places.set(end, place);
    while (this.places.size > PLACES_KEPT) {
      const [oldest, gone] = this.places.entries().next().value!;
      this.places.delete(oldest);
      this.dropped(gone);
    }
    this.pair();
  }

  /** The place of the signed mark ending at `end`, while it waits to be named: a caught shell's commands are placed
   *  from their outer command's `133;C` before that command ends (RAV-158). */
  placeAt(end: number): P | undefined {
    return this.places.get(end);
  }

  /** Rust finished a command whose marks it sent this pane. */
  finished(finish: ShownFinish): void {
    this.finishes.push(finish);
    if (this.finishes.length > FINISHES_KEPT) this.finishes.shift();
    this.pair();
  }

  private pair() {
    this.finishes = this.finishes.filter((f) => {
      const end = this.places.get(f.outputEnd);
      if (!end) return true;
      const start = f.outputStart === null ? null : (this.places.get(f.outputStart) ?? null);
      this.places.delete(f.outputEnd);
      if (f.outputStart !== null) this.places.delete(f.outputStart);
      // Rust names a pane's commands in the order they finished: nothing before this one's end will be named.
      for (const [at, place] of this.places) {
        if (at >= f.outputEnd) continue;
        this.places.delete(at);
        this.dropped(place);
      }
      this.paired(f.commandId, { start, end });
      return false;
    });
  }

  /** Lets go of every place nothing has named. */
  dispose(): void {
    for (const place of this.places.values()) this.dropped(place);
    this.places.clear();
    this.finishes = [];
  }
}
