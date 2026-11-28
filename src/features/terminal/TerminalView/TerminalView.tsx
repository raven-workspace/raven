import { Check } from "@phosphor-icons/react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { binaryBytes, concatBytes, sendInOrder, textBytes } from "../../../engines/terminal/sendInOrder";
import { copyPlain } from "../../../lib/clipboard";
import { cx } from "../../../lib/cx";
import { api } from "../../../lib/api";
import { reportError } from "../../../lib/lockSignal";
import { RavenError } from "../../../types/errors";
import { useFlash } from "../../../ui";
import { TERMINAL_OPTIONS } from "../terminalOptions";
import "./TerminalView.scss";

/**
 * Search options without match decorations: those go through xterm.js's proposed API, which stays off until find (its
 * own issue) decides how matches are highlighted.
 */
export type FindOptions = Omit<ISearchOptions, "decorations">;

/** What a terminal's owner (the panel, find, key routing) can ask of it. */
export interface TerminalHandle {
  focus: () => void;
  /** Find `term` after or before the current match and select it; false when there is none. */
  findNext: (term: string, options?: FindOptions) => boolean;
  findPrevious: (term: string, options?: FindOptions) => boolean;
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
  /**
   * A call on the session failed: attaching, typing into it or resizing it. `not_found` means the session is gone.
   * The view keeps going (later keys are still sent); how the panel shows it is RAV-126.
   */
  onSessionError?: (error: RavenError, call: SessionCall) => void;
  ref?: Ref<TerminalHandle>;
}

/** Which of the view's calls on a session failed. */
export type SessionCall = "attach" | "write" | "resize";

type Size = { cols: number; rows: number };

/** How long "Copied" shows after a link is copied: the same tick as a copy button's. */
const COPIED_MS = 1200;

/** A link a click may copy: an `http://` or `https://` URL. Anything else in the output stays inert. */
export function isWebUrl(uri: string): boolean {
  return /^https?:\/\//i.test(uri);
}

/**
 * One session, drawn with xterm.js (docs/adr/0003, design spec §2.4). Display only: Rust owns the shell and its screen,
 * and this view sends what is typed (`write`) and the size it fits to (`resize`), and draws what arrives over the
 * session's Channel. On mount it reattaches to the session, so Rust redraws its screen and scrollback from scratch;
 * unmounting only stops drawing, and the shell runs on.
 *
 * The root carries `data-terminal` (Esc and the letter keys leave it alone) and `data-hint-surface` (so `?` is a
 * question mark).
 */
export function TerminalView({ sessionId, className, onSessionError, ref }: TerminalViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ term: Terminal; search: SearchAddon; serialize: SerializeAddon } | null>(null);
  const onSessionErrorRef = useRef(onSessionError);
  const [copied, flashCopied] = useFlash(COPIED_MS);
  const [copiedUrl, setCopiedUrl] = useState("");
  const onLinkCopiedRef = useRef((url: string) => {
    setCopiedUrl(url);
    flashCopied();
  });
  useEffect(() => {
    onSessionErrorRef.current = onSessionError;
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
    // Links in target output are untrusted (SR-2), so clicking one copies it and never opens it (RAV-125): the app
    // may open no web URL. Only http(s) URLs are copied, exactly as the output shows them. Without a handler the
    // addon would `window.open` it.
    term.loadAddon(
      new WebLinksAddon((_event, uri) => {
        if (!isWebUrl(uri)) return;
        copyPlain(uri).then(() => {
          if (!disposed) onLinkCopiedRef.current(uri);
        }, reportError);
      }),
    );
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

    const report = (call: SessionCall) => (raw: unknown) => {
      if (!disposed) onSessionErrorRef.current?.(RavenError.from(raw), call);
    };
    const writes = sendInOrder<Uint8Array>((bytes) => api.terminalWrite(sessionId, bytes), concatBytes, report("write"));
    // A size the session already has is not sent again (the first fit and the first size below can both be one).
    let sentSize: Size | null = null;
    const resizes = sendInOrder<Size>(async (size) => {
      if (sentSize && sentSize.cols === size.cols && sentSize.rows === size.rows) return;
      await api.terminalResize(sessionId, size.cols, size.rows);
      sentSize = size;
    }, (_, next) => next, report("resize"));
    term.onData((data) => writes.push(textBytes(data)));
    term.onBinary((data) => writes.push(binaryBytes(data)));
    term.onResize((size) => resizes.push(size));

    /**
     * Fit the grid to the pane and send its size to the session. A hidden or collapsed pane (no size) keeps the grid
     * it has and sends nothing, so the session keeps its size: xterm.js's own 80x24 never reaches a live shell.
     * `fit` only reports a change, and the session may have been drawn at another size before, so the fitted size is
     * always pushed; one it already has is dropped.
     */
    const fitToPane = () => {
      if (root.clientWidth === 0 || root.clientHeight === 0) return;
      const size = fit.proposeDimensions();
      if (!size || !(size.cols > 0 && size.rows > 0)) return;
      fit.fit();
      resizes.push({ cols: term.cols, rows: term.rows });
    };

    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitToPane);
    });

    void (async () => {
      // Rust learns this view's size before it redraws, so the redraw is laid out for it.
      fitToPane();
      await resizes.idle();
      if (disposed) return;
      try {
        await api.terminalAttach(sessionId, (bytes) => {
          if (!disposed) term.write(bytes);
        });
      } catch (raw) {
        report("attach")(raw);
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
      {copied && (
        <p role="status" className="terminal-view__copied">
          <Check size={16} className="terminal-view__copied-icon" aria-hidden />
          <span className="terminal-view__copied-text">Copied {copiedUrl}</span>
        </p>
      )}
    </div>
  );
}
