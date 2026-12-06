import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { blockRows, isSignedMark, Osc133Scanner, ShownBlocks, type Block, type OscMark, type Place } from "../../../engines/terminal/commandBlocks";
import { api } from "../../../lib/api";
import type { FinishedEvent } from "../../../types/terminal";
import { useCaptureStore } from "../../capture/useCaptureStore";
import { useCaptureNoticeStore, wasUndone } from "../useCaptureNoticeStore";

/** The class a captured-line mark's element gets (design spec §2.3); TerminalView.scss draws it. */
export const MARK_CLASS = "terminal-view__mark";

/** A place in the buffer, kept by an xterm.js marker so it follows scrolling, trimming and reflow. */
type MarkerPlace = Place & { marker: IMarker };

/** What a pane does with its command blocks. */
export interface CaptureMarks {
  /** Resolves once the pane hears Rust's finished commands, so none finished after the attach is missed. */
  ready: Promise<void>;
  /** Output from the session's channel, before it is drawn, and only once `attached` has run. The first batch is the
   *  redraw. */
  received: (bytes: Uint8Array) => void;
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
 */
export function trackCaptureMarks(term: Terminal, sessionId: string): CaptureMarks {
  let disposed = false;
  /** Paired blocks, by Rust's number for the command, with their marks once drawn. */
  const paired = new Map<number, { block: Block<MarkerPlace>; drawn: IDisposable[] | null }>();

  const placeAtCursor = (): MarkerPlace => {
    const marker = term.registerMarker(0);
    const col = term.buffer.active.cursorX;
    return {
      marker,
      col,
      get line() {
        return marker.isDisposed ? -1 : marker.line;
      },
    };
  };
  const letGo = (place: MarkerPlace) => place.marker.dispose();

  /** Marks the rows of the block's output lines `lines` (0-based, as Rust's text counts them: a soft-wrapped line is
   *  one line, and each of its rows is marked). Lines are counted from the block's first row, so once the scrollback
   *  has trimmed that row (the output outgrew it, or a trim came while the command was being filed) no line can be
   *  placed, and none is marked rather than the wrong ones. */
  const draw = (block: Block<MarkerPlace>, lines: readonly number[]): IDisposable[] => {
    const rows = blockRows(block);
    if (!rows || lines.length === 0 || !block.start || block.start.line < 0) return [];
    const wanted = new Set(lines);
    const buffer = term.buffer.active;
    const cursorLine = buffer.baseY + buffer.cursorY;
    const made: IDisposable[] = [];
    let line = 0;
    for (let row = rows.first; row <= rows.last; row++) {
      if (row > rows.first && !buffer.getLine(row)?.isWrapped) line++;
      if (!wanted.has(line)) continue;
      const marker = term.registerMarker(row - cursorLine);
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
    letGo(entry.block.end);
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
    for (const m of scanner.feed(bytes, base)) if (m.end !== null && isSignedMark(m.data, secret)) pending.push(m);
  };

  const osc = term.parser.registerOscHandler(133, (data) => {
    const at = isSignedMark(data, secret) ? pending.findIndex((m) => m.data === data) : -1;
    if (at >= 0) {
      const { end } = pending[at]!;
      pending = pending.slice(at + 1);
      blocks.place(end!, placeAtCursor());
    }
    // Not handled: anything else that reads OSC 133 still gets it.
    return false;
  });

  // Finishes heard before the attach's number came back wait for it.
  let attach: number | null = null;
  let early: FinishedEvent[] = [];
  const finished = (event: FinishedEvent) => {
    if (event.attach !== attach || event.outputEnd === null) return;
    blocks.finished({ commandId: event.commandId, outputStart: event.outputStart, outputEnd: event.outputEnd });
  };

  const unsubscribe = useCaptureStore.subscribe((state, prev) => {
    // The vault locked: what was filed is engagement data, so its marks go.
    if (state.events.length === 0 && prev.events.length > 0) for (const commandId of [...paired.keys()]) forget(commandId);
    sync();
  });
  const unsubscribeNotices = useCaptureNoticeStore.subscribe(sync);
  const bufferChange = term.buffer.onBufferChange(sync);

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
      blocks.dispose();
      for (const commandId of [...paired.keys()]) forget(commandId);
    },
  };
}
