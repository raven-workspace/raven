import { Check } from "@phosphor-icons/react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { TERMINAL_URL_REGEX, hasUserinfo, isWebUrl, maskPassword } from "../../../engines/terminal/webUrl";
import { binaryBytes, concatBytes, sendInOrder, textBytes } from "../../../engines/terminal/sendInOrder";
import { copyPlain, copySecret } from "../../../lib/clipboard";
import { MASK } from "../../credentials/MaskedSecret/MaskedSecret";
import { paneKeyRoute } from "../../../lib/shortcuts";
import { cx } from "../../../lib/cx";
import { api } from "../../../lib/api";
import { reportError } from "../../../lib/lockSignal";
import { RavenError } from "../../../types/errors";
import { useFlash } from "../../../ui";
import { TERMINAL_OPTIONS } from "../terminalOptions";
import { paneImage, RENDER_WAIT_MS } from "../paneImage";
import { registerPane } from "../paneShots";
import { trackCaptureMarks } from "./captureMarks";
import { trackBracketedPaste } from "../bracketedPaste";
import { compareEmulatorsOn, watchEmulators } from "../../../engines/terminal/emulatorCompare";
import { activeRows, viewportRows } from "../../../engines/terminal/screenRows";
import { suggestWordlist, wordlistsFrom } from "../../../engines/terminal/wordlistSuggestion";
import { isTerminalReply } from "../../../engines/terminal/terminalReplies";
import { currentLibrary } from "../../../engines/library/store";
import { ArsenalSuggestion, type CellBox } from "../ArsenalSuggestion/ArsenalSuggestion";
import { trackPromptInput } from "./promptInput";
import "./TerminalView.scss";

/** Search options without match decorations: how matches are highlighted is find's own issue. */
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
  /**
   * Paste `text` into the session as the shell would take a paste: bracketed when the shell turned bracketed paste on,
   * so a multi-line command waits at the prompt whole (Send to terminal, design spec §2.2). It waits for the session to
   * attach, and with `waitForShell` (a session opened moments ago) for its shell's prompt, up to `SHELL_WAIT_MS`. A
   * later paste before it goes replaces it; once the session is found gone, nothing is pasted.
   */
  paste: (text: string, options?: { waitForShell?: boolean }) => void;
  /** The pane as it looks now, as a PNG (Screenshot pane, design spec §2.3). Rejects while no terminal is drawn. */
  screenshot: () => Promise<Blob>;
}

export interface TerminalViewProps {
  /** The session to draw. It must already be open in Rust; this view never opens or closes one. */
  sessionId: string;
  className?: string;
  /**
   * A call on the session failed: attaching, typing into it or resizing it. Every failure is reported here. On
   * `not_found` (the session is gone) the view also ends itself: it shows "This session has ended" and sends no more
   * keys or sizes, with its output and scrollback left readable (RAV-126). On any other error it keeps going, and
   * later keys are still sent. A session whose shell exits by itself ends the view too, without a call failing
   * (RAV-129).
   */
  onSessionError?: (error: RavenError, call: SessionCall) => void;
  ref?: Ref<TerminalHandle>;
}

/** Which of the view's calls on a session failed. */
export type SessionCall = "attach" | "write" | "resize";

/** How the view's session ended: its shell's exit code, or null when a call found it gone or a signal killed it. */
type Ended = { sessionId: string; exitCode: number | null };

/** The ended pane's notice: the exit code is given when the shell exited with one. */
const endedNotice = (exitCode: number | null) =>
  exitCode === null ? "This session has ended" : `This session has ended (exit ${exitCode})`;

type Size = { cols: number; rows: number };

/**
 * The Arsenal suggestion on show: the wordlist, where the typed line ends, the column its preview stops before, and
 * where the pane's cells are.
 */
type Suggestion = { path: string; col: number; row: number; end: number; cells: CellBox };

const sameSuggestion = (a: Suggestion | null, b: Suggestion | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.path === b.path &&
    a.col === b.col &&
    a.row === b.row &&
    a.end === b.end &&
    a.cells.width === b.cells.width &&
    a.cells.height === b.cells.height &&
    a.cells.cols === b.cells.cols &&
    a.cells.rows === b.cells.rows);

/**
 * Whether the window's last input was a pointer press rather than a key. Kept for the whole window, not per view, so a
 * pane that mounts after the click that made it (New terminal, a split pane picked from its menu) still knows how its
 * focus arrived.
 */
let lastInputByPointer = false;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => (lastInputByPointer = true), true);
  window.addEventListener("keydown", () => (lastInputByPointer = false), true);
}

/** How long "Copied" shows after a link is copied: the same tick as a copy button's. */
const COPIED_MS = 1200;

/** The longest a paste into a new session waits for its shell's prompt, for a shell that never turns bracketed paste on. */
export const SHELL_WAIT_MS = 2000;

/**
 * Resolves once the shell has turned bracketed paste on, which a line editor (zsh's, bash's readline) does as it shows
 * its prompt, or after `ms` for a shell that never does.
 */
function shellPrompt(term: Terminal, ms: number): Promise<void> {
  if (term.modes.bracketedPasteMode) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      parsed.dispose();
      resolve();
    };
    const timer = setTimeout(done, ms);
    const parsed = term.onWriteParsed(() => {
      if (term.modes.bracketedPasteMode) done();
    });
  });
}

/**
 * One session, drawn with xterm.js (docs/adr/0003, design spec §2.4). Display only: Rust owns the shell and its screen,
 * and this view sends what is typed (`write`) and the size it fits to (`resize`), and draws what arrives over the
 * session's Channel. On mount it reattaches to the session, so Rust redraws its screen and scrollback from scratch;
 * unmounting only stops drawing, and the shell runs on.
 *
 * When a call finds the session gone (`not_found`, say it was closed elsewhere), the pane ends: a line in the warning
 * amber under the output says so, and what is typed after that is dropped. The tab stays, and nothing is retried. A
 * shell that exits by itself (`exit`, a crash, a caught shell's connection dropping) ends the pane the moment Rust sends
 * `terminal-exit`, and the line gives the exit code when there is one: "This session has ended (exit 1)" (RAV-129).
 *
 * Capture's mark is drawn here (design spec §2.3, RAV-130, RAV-140): a 2px accent bar beside each output line of a
 * command Capture filed that an interpreter filed a fact from (`trackCaptureMarks`). A skipped command, one finished
 * with Capture off, or one that filed nothing has none. Its notice is a
 * toast above the status bar's Bell (§1.5, cell 10), so nothing floats over the output.
 *
 * The Arsenal suggestion floats here too (design spec §2.3, RAV-220): when the line typed at the prompt ends with a
 * tool's wordlist flag the Arsenal passes a wordlist after, its path shows after the cursor as a preview, with a chip
 * under the prompt. Insert types the path at the cursor; Dismiss takes both away for that line, typing nothing; any key
 * typed takes them away until the shell has echoed it and the line is read again. Nothing reaches the shell without
 * Insert, and no key takes the suggestion, so Tab stays the shell's completion.
 *
 * Keys are routed by `paneKeyRoute` (FR-18, design spec §3.2): Raven's chords pass to the window, ⌘C/⌘V (Ctrl+Shift+C/V
 * on Linux) copy the selection and paste as bracketed paste, and every other key is the shell's alone. The root
 * carries `data-terminal` (Esc and the letter keys leave it alone, and `matches` reads a key from inside it in the
 * terminal's scope), `data-hint-surface` (so `?` is a question mark), and `data-keyboard-focus` while focus that
 * arrived by keyboard is in the pane, for its owner to draw the focus ring.
 */
export function TerminalView({ sessionId, className, onSessionError, ref }: TerminalViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<{ term: Terminal; search: SearchAddon; serialize: SerializeAddon } | null>(null);
  const onSessionErrorRef = useRef(onSessionError);
  // A paste waiting for the session to attach (or its shell to start), and the attached terminal's way of taking it.
  const queuedPaste = useRef<{ text: string; waitForShell: boolean } | null>(null);
  const flushPaste = useRef<() => void>(() => {});
  // Whether the terminal had focus when its xterm.js was last disposed, so the next one takes it back (a remount of
  // the same view, as React's development mode does to every new effect).
  const hadFocus = useRef(false);
  const [copied, flashCopied] = useFlash(COPIED_MS);
  const [copiedUrl, setCopiedUrl] = useState("");
  // The session this view found gone or saw exit, if any. Keyed by id, so a view moved to another session starts live
  // again.
  const [endedSession, setEndedSession] = useState<Ended | null>(null);
  const ended = endedSession?.sessionId === sessionId;
  // The session this view found with no screen to redraw (RAV-83), until its output shows again.
  const [blankSession, setBlankSession] = useState<string | null>(null);
  const blank = blankSession === sessionId && !ended;
  // Whether the pane's focus arrived by keyboard (Tab, ^`): only then is its focus ring drawn (design spec §3.2).
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  // Insert and Dismiss, as the attached terminal does them.
  const suggestionActions = useRef({ insert: () => {}, dismiss: () => {} });
  const onLinkCopiedRef = useRef((url: string) => {
    setCopiedUrl(url);
    flashCopied();
  });
  useEffect(() => {
    onSessionErrorRef.current = onSessionError;
  });

  // The last input before focus arrived says how it came: a pointer press (a click on the pane, the rail's Terminals)
  // or a key. Pressing the pane takes the ring away, as a click on any control does.
  useEffect(() => {
    const root = rootRef.current;
    const screen = screenRef.current;
    if (!root || !screen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && root.contains(e.target)) setKeyboardFocus(false);
    };
    // Only xterm.js's own textarea counts.
    const onFocusIn = (e: FocusEvent) => setKeyboardFocus(!lastInputByPointer && e.target instanceof Node && screen.contains(e.target));
    const onFocusOut = () => setKeyboardFocus(false);
    window.addEventListener("pointerdown", onPointerDown, true);
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => termRef.current?.term.focus(),
      findNext: (term, options) => termRef.current?.search.findNext(term, options) ?? false,
      findPrevious: (term, options) => termRef.current?.search.findPrevious(term, options) ?? false,
      serialize: () => termRef.current?.serialize.serialize() ?? "",
      paste: (text, options) => {
        queuedPaste.current = { text, waitForShell: options?.waitForShell ?? false };
        flushPaste.current();
      },
      screenshot: () => {
        const screen = screenRef.current;
        const term = termRef.current?.term;
        return term && screen ? paneImage(term, screen) : Promise.reject(new Error("This pane has no terminal to screenshot"));
      },
    }),
    [],
  );

  useEffect(() => {
    const root = rootRef.current;
    const screen = screenRef.current;
    if (!root || !screen) return;
    let disposed = false;
    // Set once a call finds the session gone; nothing more is sent to it after that.
    let gone = false;

    // The proposed API is on for decorations, which draw the captured-line marks.
    const term = new Terminal({ ...TERMINAL_OPTIONS, allowProposedApi: true, theme: { ...TERMINAL_OPTIONS.theme } });
    const fit = new FitAddon();
    const search = new SearchAddon();
    const serialize = new SerializeAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(serialize);
    // Links in target output are untrusted (SR-2), so clicking one copies it and never opens it (RAV-125): the app
    // may open no web URL. Only http(s) URLs are copied, exactly as the output shows them. Without a handler the
    // addon would `window.open` it. A URL with credentials in it (`user:pass@`, or only `user@`) is copied as a secret,
    // so the clipboard is wiped when the vault locks, and its notice hides the password (RAV-128). Raven's pattern
    // never ends a link inside a URL's credentials, where the addon's own could link the start of a password (RAV-205).
    term.loadAddon(
      new WebLinksAddon(
        (_event, uri) => {
          if (!isWebUrl(uri)) return;
          (hasUserinfo(uri) ? copySecret(uri) : copyPlain(uri)).then(() => {
            if (!disposed) onLinkCopiedRef.current(maskPassword(uri, MASK));
          }, reportError);
        },
        { urlRegex: TERMINAL_URL_REGEX },
      ),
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
    // Proof (design spec §2.3): Capture shoots the pane a flag printed in, and reads what it shows for the host's IP.
    // Once what has arrived is parsed, the rows in view are what the picture shows. A pane disposed meanwhile parses
    // nothing more, so the wait is capped.
    const read = async () => {
      await Promise.race([new Promise<void>((resolve) => term.write("", resolve)), new Promise((resolve) => setTimeout(resolve, RENDER_WAIT_MS))]);
      return viewportRows(term.buffer.active, term.rows).join("\n");
    };
    const unregister = registerPane(sessionId, {
      read,
      shoot: async () => {
        const text = await read();
        return { png: await paneImage(term, screen), text };
      },
    });
    const marks = trackCaptureMarks(term, sessionId);
    // Send to terminal reads the shell's bracketed paste mode from here, as this pane last parsed it (RAV-157).
    const pasteMode = trackBracketedPaste(term, sessionId);
    // The hidden developer setting (RAV-72): once output goes quiet, what xterm.js drew is held to libghostty-vt's
    // screen, and any difference is logged. Never in a release build.
    const emulators = import.meta.env.DEV && compareEmulatorsOn()
      ? watchEmulators({
          xterm: () => new Promise((resolve) => term.write("", () => resolve(activeRows(term.buffer.active, term.rows)))),
          libghosttyVt: () => api.terminalScreenRows(sessionId),
          differ: (differences) => console.warn(`Raven: xterm.js and libghostty-vt disagree on ${sessionId}`, differences),
        })
      : null;
    if (hadFocus.current) {
      hadFocus.current = false;
      term.focus();
    }

    // Key routing (FR-18, design spec §3.2): every key without ⌘ is the shell's, but for the panel's ^`, ^⇧` and ^⇧M.
    // xterm.js leaves a key the handler refuses alone, so Raven's chords go on to the window. The shell's keys stop
    // here, so none of Raven's listeners further up (a page's ⌥ keys, an uppercase letter xterm.js types on keypress)
    // ever hears them. xterm.js asks about keydown, keypress and keyup alike; copy and paste act on keydown only.
    term.attachCustomKeyEventHandler((e) => {
      const route = paneKeyRoute(e);
      if (route === "raven") return false;
      e.stopPropagation();
      if (route === "shell" || route === "native") return true;
      if (e.type === "keydown") {
        e.preventDefault();
        if (route === "copy") {
          const selection = term.getSelection();
          if (selection) copyPlain(selection).catch(reportError);
        } else {
          navigator.clipboard.readText().then((text) => {
            if (!disposed && !gone && text) term.paste(text);
          }, reportError);
        }
      }
      return false;
    });

    const report = (call: SessionCall) => (raw: unknown) => {
      if (disposed) return;
      const error = RavenError.from(raw);
      if (error.code === "not_found" && !gone) {
        gone = true;
        // An exit already seen keeps its wording, code and all.
        setEndedSession((was) => (was?.sessionId === sessionId ? was : { sessionId, exitCode: null }));
      }
      onSessionErrorRef.current?.(error, call);
    };
    // Keys typed while a call was out wait in the queue; once the session is gone they are dropped, not sent.
    const writes = sendInOrder<Uint8Array>(
      async (bytes) => {
        if (!gone) await api.terminalWrite(sessionId, bytes);
      },
      concatBytes,
      report("write"),
    );
    // A size the session already has is not sent again (the first fit and the first size below can both be one).
    let sentSize: Size | null = null;
    const resizes = sendInOrder<Size>(async (size) => {
      if (gone) return;
      if (sentSize && sentSize.cols === size.cols && sentSize.rows === size.rows) return;
      await api.terminalResize(sessionId, size.cols, size.rows);
      sentSize = size;
    }, (_, next) => next, report("resize"));
    // The Arsenal suggestion (design spec §2.3): read from the line typed at the prompt once the shell has echoed it,
    // at most once a frame. Lines dismissed at a prompt stay dismissed until the shell shows its next one.
    let shown: { path: string; text: string } | null = null;
    const dismissed = { prompt: -1, lines: new Set<string>() };
    const show = (next: Suggestion | null) => setSuggestion((was) => (sameSuggestion(was, next) ? was : next));
    const cells = (): CellBox => {
      const drawn = screen.querySelector<HTMLElement>(".xterm-screen");
      const width = drawn && term.cols > 0 ? drawn.clientWidth / term.cols : 0;
      const height = drawn && term.rows > 0 ? drawn.clientHeight / term.rows : 0;
      return { width, height, cols: term.cols, rows: term.rows };
    };
    const suggest = () => {
      const line = gone ? null : input.read();
      if (dismissed.prompt !== input.prompt()) {
        dismissed.prompt = input.prompt();
        dismissed.lines.clear();
      }
      const path = line && !dismissed.lines.has(line.text) ? suggestWordlist(line.text, wordlistsFrom(currentLibrary().commands)) : null;
      shown = line && path ? { path, text: line.text } : null;
      show(line && path ? { path, col: line.col, row: line.row, end: line.end, cells: cells() } : null);
    };
    let suggestFrame = 0;
    let suggestScheduled = false;
    const scheduleSuggest = () => {
      if (suggestScheduled || disposed) return;
      suggestScheduled = true;
      suggestFrame = requestAnimationFrame(() => {
        suggestScheduled = false;
        if (!disposed) suggest();
      });
    };
    const input = trackPromptInput(term, scheduleSuggest);

    // The shell exited by itself (RAV-129): the pane ends at once, as a failed call's `not_found` would end it, and the
    // exit's wording wins over one that ended it first. From a promise, so a webview that can't listen only goes
    // without it: the next key's `not_found` still ends the pane.
    let unlistenExit: (() => void) | null = null;
    void Promise.resolve()
      .then(() =>
        api.onTerminalExit((event) => {
          if (disposed || event.sessionId !== sessionId) return;
          gone = true;
          hideSuggestion();
          setEndedSession({ sessionId, exitCode: event.exitCode });
        }),
      )
      .then((stop) => {
        if (typeof stop !== "function") return;
        if (disposed) stop();
        else unlistenExit = stop;
      })
      .catch(() => {});
    const hideSuggestion = () => {
      shown = null;
      show(null);
    };
    suggestionActions.current = {
      // Typed as keys are, in order with them; the shell echoes the path and the line no longer asks for one.
      insert: () => {
        if (shown && !gone) term.input(shown.path, true);
        term.focus();
      },
      dismiss: () => {
        if (shown) dismissed.lines.add(shown.text);
        hideSuggestion();
        term.focus();
      },
    };

    term.onData((data) => {
      // Anything typed or pasted takes the suggestion away; the line is read again once the shell echoes it. xterm.js's
      // own replies (a focus report, a cursor-position reply, a mouse report) type nothing, so the chip stays.
      if (!isTerminalReply(data)) hideSuggestion();
      writes.push(textBytes(data));
    });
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
      // The marks hear Rust's finished commands before the redraw, so none that finishes after it is missed.
      await Promise.all([resizes.idle(), marks.ready]);
      if (disposed) return;
      try {
        // Output waits for the attach's reply, which says which marks are Raven's own: then every mark is read
        // knowing that, the redraw's included. The reply comes as soon as the redraw is asked for.
        let held: Uint8Array[] | null = [];
        const draw = (bytes: Uint8Array) => {
          // Output means the session has a screen again: the blank notice goes.
          if (bytes.length > 0) setBlankSession(null);
          marks.received(bytes);
          term.write(bytes, marks.drawn);
          emulators?.output();
        };
        const attached = await api.terminalAttach(sessionId, (bytes) => {
          if (disposed) return;
          if (held) held.push(bytes);
          else draw(bytes);
        });
        if (!disposed) {
          marks.attached(attached.attach, attached.markSecret);
          input.attached(attached.markSecret);
          if (attached.blank && held.length === 0) setBlankSession(sessionId);
          for (const bytes of held) draw(bytes);
        }
        held = null;
      } catch (raw) {
        report("attach")(raw);
        // A session found gone still shows its notice, which takes a row from the screen: the grid must refit to
        // leave it room. Its sizes go nowhere, since the resize sender drops them once the session is gone.
        if (!disposed && gone) observer.observe(screen);
        return;
      }
      if (disposed) return;
      // The screen, not the root: the ended notice takes a row from the screen without changing the root's size.
      observer.observe(screen);
      // Attached: a paste waiting for it goes now (after the shell's prompt, for a new session), and later ones at once.
      let waiting = false;
      const flush = async () => {
        const first = queuedPaste.current;
        if (!first || waiting || disposed || gone) return;
        if (first.waitForShell) {
          waiting = true;
          await shellPrompt(term, SHELL_WAIT_MS);
          waiting = false;
        }
        // Torn down while it waited: the paste stays queued for the view that replaces this one.
        if (disposed || gone) return;
        // A paste asked for while this one waited replaces it.
        const paste = queuedPaste.current;
        queuedPaste.current = null;
        if (paste) term.paste(paste.text);
      };
      flushPaste.current = () => void flush();
      flushPaste.current();
    })();

    return () => {
      disposed = true;
      unlistenExit?.();
      flushPaste.current = () => {};
      observer.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(suggestFrame);
      suggestionActions.current = { insert: () => {}, dismiss: () => {} };
      setSuggestion(null);
      input.dispose();
      termRef.current = null;
      unregister();
      hadFocus.current = term.textarea !== undefined && term.textarea === document.activeElement;
      marks.dispose();
      pasteMode.dispose();
      emulators?.dispose();
      term.dispose();
    };
  }, [sessionId]);

  return (
    <div
      ref={rootRef}
      data-terminal=""
      data-hint-surface=""
      data-keyboard-focus={keyboardFocus ? "" : undefined}
      className={cx("terminal-view", className)}
    >
      <div ref={screenRef} className="terminal-view__screen" />
      {suggestion && !ended && (
        <ArsenalSuggestion
          path={suggestion.path}
          col={suggestion.col}
          row={suggestion.row}
          end={suggestion.end}
          cells={suggestion.cells}
          onInsert={() => suggestionActions.current.insert()}
          onDismiss={() => suggestionActions.current.dismiss()}
        />
      )}
      {copied && (
        <div className="terminal-view__float">
          <p role="status" className="terminal-view__copied">
            <Check size={16} className="terminal-view__copied-icon" aria-hidden />
            <span className="terminal-view__copied-text">Copied {copiedUrl}</span>
          </p>
        </div>
      )}
      {ended && (
        <p role="status" className="terminal-view__ended">
          {endedNotice(endedSession.exitCode)}
        </p>
      )}
      {blank && (
        <p role="status" className="terminal-view__ended">
          Raven couldn't redraw this terminal. Output from here on will show.
        </p>
      )}
    </div>
  );
}
