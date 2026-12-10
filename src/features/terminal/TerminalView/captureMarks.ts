import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { blockRows, isSignedMark, Osc133Scanner, ShownBlocks, type OscMark, type Place } from "../../../engines/terminal/commandBlocks";
import { api } from "../../../lib/api";
import type { FinishedEvent, NestedPlace } from "../../../types/terminal";
import { useCaptureStore } from "../../capture/useCaptureStore";
import { useCaptureNoticeStore, wasUndone } from "../useCaptureNoticeStore";

/** The class a captured-line mark's element gets (design spec §2.3); TerminalView.scss draws it. */
export const MARK_CLASS = "terminal-view__mark";

/** A place in the buffer, kept by an xterm.js marker so it follows scrolling, trimming and reflow. `at` is where the
 *  signed mark drawn there ends in the output, for one. */
type MarkerPlace = Place & { marker: IMarker; at: number | null };

/** Caught-shell commands kept waiting for the pane to draw the output they were filed at; the oldest go past this. */
export const NESTED_KEPT = 64;

/**
 * A command's output rows: from its `133;C` to its `133;D` for one Raven's own shell ran, or, for one a caught shell
 * ran (`end` null: it has no marks of its own), from the row its output starts on, to the cursor's.
 */
interface Rows {
  start: MarkerPlace | null;
  end: MarkerPlace | null;
}

/** A caught shell's command Rust filed, waiting for the pane to draw the output it was filed at (RAV-158). */
interface WaitingNested {
  commandId: number;
  place: NestedPlace;
  /** Its outer command's `133;C`, once found. */
  outer: MarkerPlace | null;
}

/** What a pane does with its command blocks. */
export interface CaptureMarks {
  /** Resolves once the pane hears Rust's finished commands, so none finished after the attach is missed. */
  ready: Promise<void>;
  /** Output from the session's channel, before it is drawn, and only once `attached` has run. The first batch is the
   *  redraw. */
  received: (bytes: Uint8Array) => void;
  /** xterm.js has parsed the next batch `received` was given: its write's callback, in order. */
  drawn: () => void;
  /** What `terminalAttach` returned: the attach's number, which the finished commands that are this pane's name, and
   *  the secret Raven's own marks carry. */
  attached: (attach: number, markSecret: string) => void;
  dispose: () => void;
}

/**
 * Marks the output lines each command Capture filed from this pane's session was filed from (design spec §2.3, RAV-130,
 * RAV-140): a 2px accent bar beside each row of a line an interpreter filed something from (a service, a credential, a
 * privesc vector), drawn as an xterm.js decoration, so its place and height come from xterm.js's own rows and follow
 * the buffer as it scrolls, trims and reflows. The rest of the output, which went to the Log all the same, has none.
 *
 * Which rows comes from Rust alone: each finished command names where its signed `133;C` and `133;D` end in this
 * pane's output, and the pane notes where its cursor was at every OSC 133 it draws (`ShownBlocks`). Which of its lines
 * comes from the capture store, as does whether it was filed, so a skipped command, one filed with Capture off, or
 * one that filed nothing has no mark. Marks go on Undo or a vault lock, never because the store let an old event go.
 *
 * Only commands whose `133;D` the pane drew get marks: a redraw (the pane mounting again) carries no marks.
 *
 * A command a caught shell ran (`nc -lvnp`, `ssh`) has no signed marks, and is filed when its next prompt shows, while
 * its outer command still runs (RAV-85). Rust places it from the outer command's signed `133;C` instead (RAV-158): the
 * logical line its output starts on, counted from that mark's row, which the pane counts too, once it has drawn the
 * output Rust had sent when it was filed. So its lines are marked as soon as it is filed, by the same rule, and the
 * outer command, which keeps only its own output from before the first prompt, marks only its own lines when it ends.
 */
export function trackCaptureMarks(term: Terminal, sessionId: string): CaptureMarks {
  let disposed = false;
  /** Placed commands, by Rust's number for the command, with their marks once drawn. */
  const paired = new Map<number, { block: Rows; drawn: IDisposable[] | null }>();

  const cursorLine = () => term.buffer.active.baseY + term.buffer.active.cursorY;
  /** A place on buffer row `row` (the cursor's by default), at column `col`. */
  const placeAt = (at: number | null, row = cursorLine(), col = term.buffer.active.cursorX): MarkerPlace => {
    const marker = term.registerMarker(row - cursorLine());
    return {
      marker,
      col,
      at,
      get line() {
        return marker.isDisposed ? -1 : marker.line;
      },
    };
  };
  // Caught shells' commands waiting for their output to be drawn, oldest first (RAV-158).
  let nested: WaitingNested[] = [];
  /** Outer commands' `133;C` places let go while a waiting caught-shell command still names them: kept until none
   *  does, so an outer command that failed or was undone before its last nested command was drawn can't take that
   *  command's place with it. */
  const kept = new Set<MarkerPlace>();
  const named = (place: MarkerPlace) =>
    nested.some((waiting) => waiting.outer === place || (place.at !== null && waiting.place.outerStart === place.at));
  const letGo = (place: MarkerPlace) => {
    if (named(place)) kept.add(place);
    else place.marker.dispose();
  };
  /** Lets go of the kept places no waiting command names any more. */
  const releaseKept = () => {
    for (const place of kept) {
      if (named(place)) continue;
      kept.delete(place);
      place.marker.dispose();
    }
  };

  /** Marks the rows of the block's output lines `lines` (0-based, as Rust's text counts them: a soft-wrapped line is
   *  one line, and each of its rows is marked). Lines are counted from the block's first row, so once the scrollback
   *  has trimmed that row (the output outgrew it, or a trim came while the command was being filed) no line can be
   *  placed, and none is marked rather than the wrong ones. */
  const draw = ({ start, end }: Rows, lines: readonly number[]): IDisposable[] => {
    if (lines.length === 0 || !start || start.line < 0) return [];
    const rows = end ? blockRows({ start, end }) : { first: start.line, last: cursorLine() };
    if (!rows) return [];
    const wanted = new Set(lines);
    const buffer = term.buffer.active;
    const made: IDisposable[] = [];
    let line = 0;
    for (let row = rows.first; row <= rows.last; row++) {
      if (row > rows.first && !buffer.getLine(row)?.isWrapped) line++;
      if (!wanted.has(line)) continue;
      const marker = term.registerMarker(row - cursorLine());
      made.push(marker);
      const decoration = term.registerDecoration({ marker, x: 0, width: 1 });
      if (!decoration) continue;
      made.push(decoration);
      decoration.onRender((el) => el.classList.add(MARK_CLASS));
    }
    return made;
  };

  const forget = (commandId: number) => {
    const entry = paired.get(commandId);
    if (!entry) return;
    for (const d of entry.drawn ?? []) d.dispose();
    if (entry.block.start) letGo(entry.block.start);
    if (entry.block.end) letGo(entry.block.end);
    paired.delete(commandId);
  };

  const sync = () => {
    if (disposed) return;
    const { events } = useCaptureStore.getState();
    const notices = useCaptureNoticeStore.getState();
    // Marks are made in the normal buffer, where the output is: a full-screen program waits.
    const normal = term.buffer.active.type === "normal";
    for (const [commandId, entry] of paired) {
      const event = events.find((e) => e.commandId === commandId);
      if (event?.outcome === "filed") {
        if (!entry.drawn && normal) entry.drawn = draw(entry.block, event.lines);
      } else if (event || wasUndone(notices, commandId)) {
        // Skipped, failed for good, or undone: it will never have marks. With no event, it is either waiting to be
        // filed or kept after the store let its event go.
        forget(commandId);
      }
    }
  };

  const blocks = new ShownBlocks<MarkerPlace>((commandId, block) => {
    paired.set(commandId, { block, drawn: null });
    sync();
  }, letGo);

  /** The outer command's signed `133;C` ending at `at`: waiting for its command to end, in its block once it has, or
   *  kept for a waiting caught-shell command after its command was forgotten. */
  const outerStart = (at: number): MarkerPlace | null => {
    const waiting = blocks.placeAt(at);
    if (waiting) return waiting;
    for (const { block } of paired.values()) if (block.start?.at === at) return block.start;
    // Let go of while a waiting command named it, before that command had found it.
    for (const place of kept) if (place.at === at) return place;
    return null;
  };

  /** The first buffer row of logical line `line`, counted from row `from` (0), up to the cursor's row; null past it. */
  const rowOfLine = (from: number, line: number): number | null => {
    const buffer = term.buffer.active;
    const last = cursorLine();
    let at = 0;
    for (let row = from; row <= last; row++) {
      if (row > from && !buffer.getLine(row)?.isWrapped) at++;
      if (at === line) return row;
    }
    return null;
  };

  // How much output xterm.js has parsed: each batch's end, past the redraw, in the order the batches were written.
  let parsed = 0;
  const writes: number[] = [];

  /** Places each waiting caught-shell command whose output the pane has drawn, from its outer command's `133;C`. */
  const placeNested = () => {
    // Rows are counted in the normal buffer, where the output is: a full-screen program waits.
    if (disposed || term.buffer.active.type !== "normal") return;
    nested = nested.filter((waiting) => {
      if (waiting.place.drawnBy > parsed) return true;
      const outer = waiting.outer ?? outerStart(waiting.place.outerStart);
      // Its outer command's start is gone (trimmed, or never drawn here): its lines can't be placed, so none is marked.
      const row = outer && outer.line >= 0 ? rowOfLine(outer.line, waiting.place.firstLine) : null;
      if (row !== null) {
        paired.set(waiting.commandId, { block: { start: placeAt(null, row, 0), end: null }, drawn: null });
      }
      return false;
    });
    releaseKept();
    sync();
  };

  const nestedFinished = (commandId: number, place: NestedPlace) => {
    nested.push({ commandId, place, outer: outerStart(place.outerStart) });
    if (nested.length > NESTED_KEPT) nested.shift();
    placeNested();
    releaseKept();
  };

  // The signed 133;C and 133;D marks in the output past the redraw, oldest first, waiting for xterm.js to parse
  // them; each is matched to its handler call by its text, so the two can't drift apart. Forged marks, without the
  // session's secret, are never kept, so however many target output prints, they take no room here or in `blocks`.
  const scanner = new Osc133Scanner();
  let secret = "";
  let pending: OscMark[] = [];
  let sent = 0;
  let redrawn = false;
  const received = (bytes: Uint8Array) => {
    const base = redrawn ? sent : null;
    if (redrawn) sent += bytes.length;
    redrawn = true;
    writes.push(sent);
    for (const m of scanner.feed(bytes, base)) if (m.end !== null && isSignedMark(m.data, secret)) pending.push(m);
  };

  const osc = term.parser.registerOscHandler(133, (data) => {
    const at = isSignedMark(data, secret) ? pending.findIndex((m) => m.data === data) : -1;
    if (at >= 0) {
      const { end } = pending[at]!;
      pending = pending.slice(at + 1);
      blocks.place(end!, placeAt(end!));
    }
    // Not handled: anything else that reads OSC 133 still gets it.
    return false;
  });

  // Finishes heard before the attach's number came back wait for it.
  let attach: number | null = null;
  let early: FinishedEvent[] = [];
  const finished = (event: FinishedEvent) => {
    if (event.attach !== attach) return;
    if (event.nested) nestedFinished(event.commandId, event.nested);
    if (event.outputEnd === null) return;
    blocks.finished({ commandId: event.commandId, outputStart: event.outputStart, outputEnd: event.outputEnd });
  };

  const unsubscribe = useCaptureStore.subscribe((state, prev) => {
    // The vault locked: what was filed is engagement data, so its marks go.
    if (state.events.length === 0 && prev.events.length > 0) {
      for (const commandId of [...paired.keys()]) forget(commandId);
      nested = [];
      releaseKept();
    }
    sync();
  });
  const unsubscribeNotices = useCaptureNoticeStore.subscribe(sync);
  const bufferChange = term.buffer.onBufferChange(placeNested);

  let unlisten: (() => void) | null = null;
  const ready = Promise.resolve()
    .then(() =>
      api.onTerminalFinished((event) => {
        if (disposed || event.sessionId !== sessionId) return;
        if (attach === null) early.push(event);
        else finished(event);
      }),
    )
    .then((stop) => {
      if (typeof stop !== "function") return;
      if (disposed) stop();
      else unlisten = stop;
    })
    // A webview that can't listen only goes without marks.
    .catch(() => {});

  return {
    ready,
    received,
    drawn: () => {
      parsed = writes.shift() ?? parsed;
      if (nested.length > 0) placeNested();
    },
    attached: (n, markSecret) => {
      attach = n;
      secret = markSecret;
      for (const event of early) finished(event);
      early = [];
    },
    dispose: () => {
      disposed = true;
      unlisten?.();
      unsubscribe();
      unsubscribeNotices();
      bufferChange.dispose();
      osc.dispose();
      nested = [];
      blocks.dispose();
      for (const commandId of [...paired.keys()]) forget(commandId);
      releaseKept();
    },
  };
}
