import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { blockRows, CommandBlocks, parseOsc133, type Block, type Place } from "../../../engines/terminal/commandBlocks";
import { api } from "../../../lib/api";
import { useCaptureStore, type CaptureEvent } from "../../capture/useCaptureStore";

/** The class a captured-line mark's element gets (design spec §2.3); TerminalView.scss draws it. */
export const MARK_CLASS = "terminal-view__mark";

/** A place in the buffer, kept by an xterm.js marker so it follows scrolling, trimming and reflow. */
type MarkerPlace = Place & { marker: IMarker };

/** What a pane does with its command blocks. */
export interface CaptureMarks {
  /** Resolves once the pane hears Rust's finished commands, so none is missed before the redraw. */
  ready: Promise<void>;
  /** Rust is redrawing the pane from scratch: blocks seen so far pair with nothing after. */
  redrawn: () => void;
  dispose: () => void;
}

/**
 * Marks the output rows of each command Capture filed from this pane's session (design spec §2.3, RAV-130): a 2px
 * accent bar beside each row, drawn as an xterm.js decoration, so its place and height come from xterm.js's own rows
 * and follow the buffer as it scrolls, trims and reflows. The rows are read from the OSC 133 marks the pane draws,
 * paired with the commands Rust finishes (`CommandBlocks`); whether one was filed comes from the capture store, so a
 * skipped command, or one filed with Capture off, has no mark, and Undo takes its marks away.
 *
 * Only commands that finish while the pane is drawing get marks: a redraw (the pane mounting again) carries no marks.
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

  const draw = (block: Block<MarkerPlace>): IDisposable[] => {
    const rows = blockRows(block);
    if (!rows) return [];
    const buffer = term.buffer.active;
    const cursorLine = buffer.baseY + buffer.cursorY;
    const made: IDisposable[] = [];
    for (let row = rows.first; row <= rows.last; row++) {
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

  const sync = (events: readonly CaptureEvent[]) => {
    if (disposed) return;
    // Marks are made in the normal buffer, where the output is: a full-screen program waits.
    const normal = term.buffer.active.type === "normal";
    for (const [commandId, entry] of paired) {
      const event = events.find((e) => e.commandId === commandId);
      if (event?.outcome === "filed") {
        if (!entry.drawn && normal) entry.drawn = draw(entry.block);
      } else if (event || entry.drawn) {
        // Skipped, failed for good, or undone (its event is gone): it will never have marks.
        forget(commandId);
      }
    }
  };

  const blocks = new CommandBlocks<MarkerPlace>(
    (commandId, block) => {
      paired.set(commandId, { block, drawn: null });
      sync(useCaptureStore.getState().events);
    },
    letGo,
  );

  const osc = term.parser.registerOscHandler(133, (data) => {
    const mark = parseOsc133(data);
    if (mark) blocks.mark(mark, placeAtCursor, Date.now());
    // Not handled: anything else that reads OSC 133 still gets it.
    return false;
  });
  const unsubscribe = useCaptureStore.subscribe((s) => sync(s.events));
  const bufferChange = term.buffer.onBufferChange(() => sync(useCaptureStore.getState().events));

  let unlisten: (() => void) | null = null;
  const ready = Promise.resolve()
    .then(() =>
      api.onTerminalFinished((event) => {
        if (!disposed && event.sessionId === sessionId) blocks.finished(event.commandId, Date.now());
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
    redrawn: () => blocks.reset(),
    dispose: () => {
      disposed = true;
      unlisten?.();
      unsubscribe();
      bufferChange.dispose();
      osc.dispose();
      for (const commandId of [...paired.keys()]) forget(commandId);
    },
  };
}
