import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { binaryBytes, concatBytes, sendInOrder, textBytes } from "../../../engines/terminal/sendInOrder";
import { cx } from "../../../lib/cx";
import { api } from "../../../lib/api";
import { RavenError } from "../../../types/errors";
import { TERMINAL_OPTIONS } from "../terminalOptions";
import "./TerminalView.scss";

/** What a terminal's owner (the panel, find, key routing) can ask of it. */
export interface TerminalHandle {
  focus: () => void;
  /** Find `term` after or before the current match, highlighting it; false when there is none. */
  findNext: (term: string, options?: ISearchOptions) => boolean;
  findPrevious: (term: string, options?: ISearchOptions) => boolean;
  /**
   * The screen as xterm.js drew it, as VT text. Only for redrawing a renderer: it is never evidence, which is read
   * from Rust's own terminal state (docs/adr/0003).
   */
  serialize: () => string;
}

export interface TerminalViewProps {
  /** The session to draw. It must already be open in Rust; this view never opens or closes one. */
  sessionId: string;
  className?: string;
  /** Attaching failed: the session is gone (`not_found`) or Rust could not reach it. */
  onAttachError?: (error: RavenError) => void;
  ref?: Ref<TerminalHandle>;
}

type Size = { cols: number; rows: number };

/**
 * One session, drawn with xterm.js (docs/adr/0003, design spec §2.4). Display only: Rust owns the shell and its screen,
 * and this view sends what is typed (`write`) and the size it fits to (`resize`), and draws what arrives over the
 * session's Channel. On mount it reattaches to the session, so Rust redraws its screen and scrollback from scratch;
 * unmounting only stops drawing, and the shell runs on.
 *
 * The root carries `data-terminal` (Esc and the letter keys leave it alone) and `data-hint-surface` (so `?` is a
 * question mark).
 */
export function TerminalView({ sessionId, className, onAttachError, ref }: TerminalViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ term: Terminal; search: SearchAddon; serialize: SerializeAddon } | null>(null);
  const onAttachErrorRef = useRef(onAttachError);
  useEffect(() => {
    onAttachErrorRef.current = onAttachError;
  });

  useImperativeHandle(
    ref,
    () => ({
      focus: () => termRef.current?.term.focus(),
      findNext: (term, options) => termRef.current?.search.findNext(term, options) ?? false,
      findPrevious: (term, options) => termRef.current?.search.findPrevious(term, options) ?? false,
      serialize: () => termRef.current?.serialize.serialize() ?? "",
    }),
    [],
  );

  useEffect(() => {
    const root = rootRef.current;
    const screen = screenRef.current;
    if (!root || !screen) return;
    let disposed = false;

    const term = new Terminal({ ...TERMINAL_OPTIONS, theme: { ...TERMINAL_OPTIONS.theme } });
    const fit = new FitAddon();
    const search = new SearchAddon();
    const serialize = new SerializeAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(serialize);
    // Links in target output are untrusted (SR-2), and the app may open no web URL, so a link is marked and nothing
    // more: activating one does nothing (RAV-125 asks what it should do). Without a handler the addon would
    // `window.open` it.
    term.loadAddon(new WebLinksAddon(() => {}));
    term.open(screen);
    try {
      const webgl = new WebglAddon();
      // A lost GPU context falls back to xterm.js's DOM renderer rather than a blank pane.
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // No WebGL2 here: the DOM renderer draws instead.
    }
    termRef.current = { term, search, serialize };

    // Which keys reach Raven rather than the shell is key routing's (RAV-88). Until then every key goes to the shell.
    term.attachCustomKeyEventHandler(() => true);

    const writes = sendInOrder<Uint8Array>((bytes) => api.terminalWrite(sessionId, bytes), concatBytes);
    // A size the session already has is not sent again (the first fit and the first size below can both be one).
    let sentSize: Size | null = null;
    const resizes = sendInOrder<Size>(async (size) => {
      if (sentSize && sentSize.cols === size.cols && sentSize.rows === size.rows) return;
      await api.terminalResize(sessionId, size.cols, size.rows);
      sentSize = size;
    }, (_, next) => next);
    term.onData((data) => writes.push(textBytes(data)));
    term.onBinary((data) => writes.push(binaryBytes(data)));
    term.onResize((size) => resizes.push(size));

    /** Fit the grid to the pane; a hidden or collapsed pane (no size) keeps the grid it has. */
    const fitToPane = () => {
      if (root.clientWidth === 0 || root.clientHeight === 0) return;
      const size = fit.proposeDimensions();
      if (!size || !(size.cols > 0 && size.rows > 0)) return;
      fit.fit();
    };

    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitToPane);
    });

    void (async () => {
      fitToPane();
      // Rust learns this view's size before it redraws, so the redraw is laid out for it. `fit` only reports a
      // change, and the session may have been drawn at another size before, so the first size is always sent.
      resizes.push({ cols: term.cols, rows: term.rows });
      await resizes.idle();
      if (disposed) return;
      try {
        await api.terminalAttach(sessionId, (bytes) => {
          if (!disposed) term.write(bytes);
        });
      } catch (raw) {
        if (!disposed) onAttachErrorRef.current?.(RavenError.from(raw));
        return;
      }
      if (disposed) return;
      observer.observe(root);
    })();

    return () => {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      termRef.current = null;
      term.dispose();
    };
  }, [sessionId]);

  return (
    <div ref={rootRef} data-terminal="" data-hint-surface="" className={cx("terminal-view", className)}>
      <div ref={screenRef} className="terminal-view__screen" />
    </div>
  );
}
