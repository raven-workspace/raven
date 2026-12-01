import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import type { FinishedEvent } from "../../../types/terminal";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Output = (bytes: Uint8Array) => void;
type Size = { cols: number; rows: number };
type Finished = (event: FinishedEvent) => void;

// xterm.js draws to a canvas jsdom doesn't have, so it is faked: each Terminal records what it was given and lets the
// test type into it, resize it and see what it was asked to draw. Hoisted, since the module mocks below use it.
const h = vi.hoisted(() => {
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    written: Uint8Array[] = [];
    addons: unknown[] = [];
    opened: HTMLElement | null = null;
    disposed = false;
    keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
    data: ((d: string) => void)[] = [];
    binary: ((d: string) => void)[] = [];
    resized: ((s: Size) => void)[] = [];
    focus = vi.fn();
    selection = "";
    pasted: string[] = [];
    getSelection() {
      return this.selection;
    }
    /** Like xterm.js: pastes `text`, bracketed when the shell asked for it. */
    paste(text: string) {
      this.pasted.push(text);
    }
    /** The DEC private modes the shell has set; a line editor turns bracketed paste on as it shows its prompt. */
    modes = { bracketedPasteMode: false };
    writeParsed: (() => void)[] = [];
    onWriteParsed(f: () => void) {
      this.writeParsed.push(f);
      return { dispose: () => void (this.writeParsed = this.writeParsed.filter((g) => g !== f)) };
    }
    /** The shell shows its prompt: bracketed paste goes on, and xterm.js has parsed what said so. */
    prompt() {
      this.modes.bracketedPasteMode = true;
      for (const f of this.writeParsed) f();
    }
    osc = new Map<number, (data: string) => boolean>();
    parser = {
      registerOscHandler: (ident: number, f: (data: string) => boolean) => {
        this.osc.set(ident, f);
        return { dispose: () => this.osc.delete(ident) };
      },
    };
    bufferChanged: (() => void)[] = [];
    buffer = {
      active: { type: "normal", cursorX: 0, cursorY: 0, baseY: 0 },
      onBufferChange: (f: () => void) => {
        this.bufferChanged.push(f);
        return { dispose: () => void (this.bufferChanged = this.bufferChanged.filter((g) => g !== f)) };
      },
    };
    markers: { line: number; isDisposed: boolean; dispose: () => void }[] = [];
    decorations: { marker: { line: number }; el: HTMLElement; disposed: boolean }[] = [];
    /** Like xterm.js: a marker on the cursor's row, `offset` rows down. */
    registerMarker(offset = 0) {
      const marker = {
        line: this.buffer.active.baseY + this.buffer.active.cursorY + offset,
        isDisposed: false,
        dispose: () => void (marker.isDisposed = true),
      };
      this.markers.push(marker);
      return marker;
    }
    /** Like xterm.js: an element for the marker's row, rendered at once. */
    registerDecoration(options: { marker: { line: number } }) {
      const el = document.createElement("div");
      this.opened?.append(el);
      const decoration = {
        marker: options.marker,
        el,
        disposed: false,
        dispose: () => {
          decoration.disposed = true;
          el.remove();
        },
        onRender: (f: (el: HTMLElement) => void) => f(el),
      };
      this.decorations.push(decoration);
      return decoration;
    }
    /** An OSC 133 mark the bytes carry, parsed with the cursor at `row`, `col` of the buffer. */
    mark(data: string, row: number, col = 0) {
      this.buffer.active.cursorY = row;
      this.buffer.active.cursorX = col;
      this.osc.get(133)?.(data);
    }
    constructor(options: Record<string, unknown>) {
      this.options = options;
      state.terms.push(this);
    }
    loadAddon(addon: { activate?: (t: FakeTerminal) => void }) {
      this.addons.push(addon);
      addon.activate?.(this);
    }
    open(el: HTMLElement) {
      this.opened = el;
    }
    write(bytes: Uint8Array) {
      this.written.push(bytes);
    }
    dispose() {
      this.disposed = true;
    }
    attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }
    onData(f: (d: string) => void) {
      this.data.push(f);
    }
    onBinary(f: (d: string) => void) {
      this.binary.push(f);
    }
    onResize(f: (s: Size) => void) {
      this.resized.push(f);
    }
    /** What xterm does when its grid changes size. */
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
      for (const f of this.resized) f({ cols, rows });
    }
  }
  const state = {
    FakeTerminal,
    terms: [] as FakeTerminal[],
    /** The size the next fit proposes, as the pane would allow. */
    proposed: { cols: 120, rows: 30 } as Size,
    findNext: vi.fn<(term: string, options?: unknown) => boolean>(() => true),
    linkHandlers: [] as unknown[],
    webglLoaded: vi.fn(),
    outputs: [] as Output[],
    calls: [] as string[],
    finished: [] as Finished[],
    api: {
      onTerminalFinished: vi.fn(async (f: Finished) => {
        state.finished.push(f);
        return () => void (state.finished = state.finished.filter((g) => g !== f));
      }),
      hostsList: vi.fn(async () => [{ id: "h1", name: "zzweb01" }]),
      terminalAttach: vi.fn(async (id: string, out: Output) => {
        state.calls.push(`attach ${id}`);
        state.outputs.push(out);
        return { id, attach: 1, markSecret: "0f3c", blank: false };
      }),
      terminalWrite: vi.fn<(id: string, bytes: Uint8Array) => Promise<null>>(async () => null),
      terminalResize: vi.fn(async (id: string, cols: number, rows: number) => {
        state.calls.push(`resize ${id} ${cols}x${rows}`);
        return null;
      }),
      terminalClose: vi.fn(async () => null),
      terminalSpawn: vi.fn(),
    },
  };
  return state;
});

vi.mock("@xterm/xterm", () => ({ Terminal: h.FakeTerminal }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    term: InstanceType<typeof h.FakeTerminal> | null = null;
    activate(t: InstanceType<typeof h.FakeTerminal>) {
      this.term = t;
    }
    proposeDimensions() {
      return h.proposed;
    }
    fit() {
      const { cols, rows } = h.proposed;
      if (this.term && (this.term.cols !== cols || this.term.rows !== rows)) this.term.resize(cols, rows);
    }
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    findNext = h.findNext;
    findPrevious = vi.fn(() => false);
  },
}));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: class { serialize = () => "SCREEN"; } }));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {
    constructor(handler: unknown) {
      h.linkHandlers.push(handler);
    }
  },
}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss = vi.fn();
    dispose = vi.fn();
    constructor() {
      h.webglLoaded();
    }
  },
}));
vi.mock("../../../lib/api", () => ({ api: h.api }));
const undo = vi.hoisted(() => ({ undoCaptured: vi.fn<(qc: unknown, engagementId: string, entryId: string) => Promise<void>>() }));
vi.mock("../../../features/capture/terminalCapture", () => undo);
const clipboard = vi.hoisted(() => ({ copyPlain: vi.fn<(text: string) => Promise<void>>(async () => {}), copySecret: vi.fn<(text: string) => Promise<void>>(async () => {}) }));
vi.mock("../../../lib/clipboard", () => clipboard);

const { terms, findNext, linkHandlers, webglLoaded, outputs, calls, api } = h;

// The pane has a size, and ResizeObserver reports it; jsdom has neither.
let observed: (() => void)[] = [];
class FakeResizeObserver {
  constructor(private cb: () => void) {}
  observe() {
    observed.push(this.cb);
  }
  disconnect() {
    observed = observed.filter((cb) => cb !== this.cb);
  }
}

import { PLACES_KEPT } from "../../../engines/terminal/commandBlocks";
import { useCaptureStore, type CaptureEvent } from "../../../features/capture/useCaptureStore";
import { MASK } from "../../../features/credentials/MaskedSecret/MaskedSecret";
import { useCaptureNoticeStore } from "../../../features/terminal/useCaptureNoticeStore";
import { SHELL_WAIT_MS, TerminalView, type TerminalHandle } from "../../../features/terminal/TerminalView/TerminalView";
import { makeQueryClient } from "../../../lib/queryClient";
import { matches, setOs, SHORTCUTS } from "../../../lib/shortcuts";
import { RavenError } from "../../../types/errors";

const bytes = (s: string) => [...new TextEncoder().encode(s)];
const sent = () => api.terminalWrite.mock.calls.map(([id, b]) => [id, new TextDecoder().decode(b)]);

beforeEach(() => {
  terms.length = 0;
  outputs.length = 0;
  calls.length = 0;
  linkHandlers.length = 0;
  observed = [];
  h.proposed = { cols: 120, rows: 30 };
  h.finished = [];
  useCaptureStore.getState().reset();
  useCaptureNoticeStore.setState({ undone: [], dismissed: {} });
  vi.clearAllMocks();
  undo.undoCaptured.mockImplementation(async (_qc, _engagementId, entryId) => useCaptureStore.getState().undone(entryId));
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => (f(), 1));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
});

/** Mounts a view and waits for it to attach. */
async function mount(sessionId = "s1", props: Partial<Parameters<typeof TerminalView>[0]> = {}) {
  const view = render(
    <QueryClientProvider client={makeQueryClient()}>
      <TerminalView sessionId={sessionId} {...props} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(api.terminalAttach).toHaveBeenCalled());
  return view;
}

describe("TerminalView", () => {
  it("marks its root as a terminal and a hint surface", async () => {
    const { container } = await mount();
    const root = container.firstElementChild!;
    expect(root).toHaveAttribute("data-terminal");
    expect(root).toHaveAttribute("data-hint-surface");
    expect(terms[0].opened && root.contains(terms[0].opened)).toBe(true);
  });

  it("opens xterm.js with the §2.4 options and its addons", async () => {
    await mount();
    expect(terms[0].options).toMatchObject({ fontSize: 13, cursorBlink: false, scrollback: 10000, macOptionIsMeta: true });
    expect(terms[0].options.theme).toMatchObject({ background: "#000000", red: "#f2685c" });
    expect(webglLoaded).toHaveBeenCalled();
    // Fit, search, serialize and web links, then WebGL.
    expect(terms[0].addons).toHaveLength(5);
  });

  it("sends its fitted size before it attaches, so Rust redraws at that size", async () => {
    await mount();
    expect(calls).toEqual(["resize s1 120x30", "attach s1"]);
  });

  it("sends the size even when the fit matches xterm's default", async () => {
    h.proposed = { cols: 80, rows: 24 };
    await mount();
    expect(calls).toEqual(["resize s1 80x24", "attach s1"]);
  });

  it("draws what arrives over the session's channel", async () => {
    await mount();
    act(() => outputs[0](new Uint8Array(bytes("hello"))));
    expect(terms[0].written.map((b) => [...b])).toEqual([bytes("hello")]);
  });

  it("writes what is typed to the session, in order", async () => {
    await mount();
    let release!: () => void;
    api.terminalWrite.mockImplementationOnce(() => new Promise((r) => (release = () => r(null))));
    act(() => {
      terms[0].data[0]("l");
      terms[0].data[0]("s");
      terms[0].data[0]("\r");
    });
    // The second and third keys wait for the first call, then go as one.
    expect(sent()).toEqual([["s1", "l"]]);
    release();
    await waitFor(() => expect(sent()).toEqual([["s1", "l"], ["s1", "s\r"]]));
  });

  it("writes binary input byte for byte", async () => {
    await mount();
    act(() => terms[0].binary[0]("\x1b[M\xff"));
    await waitFor(() => expect(api.terminalWrite).toHaveBeenCalled());
    expect([...api.terminalWrite.mock.calls[0][1]]).toEqual([0x1b, 0x5b, 0x4d, 0xff]);
  });

  it("refits when its pane changes size and sends the new size", async () => {
    await mount();
    await waitFor(() => expect(observed).toHaveLength(1));
    h.proposed = { cols: 100, rows: 40 };
    act(() => observed[0]());
    await waitFor(() => expect(calls).toContain("resize s1 100x40"));
  });

  it("keeps its grid when its pane has no size (a hidden panel)", async () => {
    await mount();
    await waitFor(() => expect(observed).toHaveLength(1));
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 0 });
    h.proposed = { cols: 2, rows: 1 };
    act(() => observed[0]());
    expect(terms[0].cols).toBe(120);
    expect(calls.filter((c) => c.startsWith("resize"))).toEqual(["resize s1 120x30"]);
  });

  it("mounted into a pane with no size, leaves the session's size alone until the pane has one", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 0 });
    await mount();
    // No 80x24 from xterm.js's default reaches the live shell.
    expect(calls).toEqual(["attach s1"]);
    await waitFor(() => expect(observed).toHaveLength(1));
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
    act(() => observed[0]());
    await waitFor(() => expect(calls).toEqual(["attach s1", "resize s1 120x30"]));
  });

  it("sends the size once the pane has one, even when it matches xterm's default grid", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 0 });
    h.proposed = { cols: 80, rows: 24 };
    await mount();
    await waitFor(() => expect(observed).toHaveLength(1));
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
    act(() => observed[0]());
    await waitFor(() => expect(calls).toEqual(["attach s1", "resize s1 80x24"]));
  });

  it("stops drawing on unmount and never closes the session", async () => {
    const view = await mount();
    view.unmount();
    expect(terms[0].disposed).toBe(true);
    outputs[0](new Uint8Array(bytes("late")));
    expect(terms[0].written).toEqual([]);
    expect(api.terminalClose).not.toHaveBeenCalled();
  });

  it("reattaches on remount, with a new terminal Rust redraws", async () => {
    const first = await mount();
    first.unmount();
    render(<TerminalView sessionId="s1" />);
    await waitFor(() => expect(api.terminalAttach).toHaveBeenCalledTimes(2));
    expect(terms).toHaveLength(2);
    act(() => outputs[1](new Uint8Array(bytes("redraw"))));
    expect(terms[1].written.map((b) => [...b])).toEqual([bytes("redraw")]);
    expect(api.terminalSpawn).not.toHaveBeenCalled();
  });

  it("switches session by attaching to the new one", async () => {
    const view = await mount("s1");
    view.rerender(<TerminalView sessionId="s2" />);
    await waitFor(() => expect(calls).toContain("attach s2"));
    expect(terms[0].disposed).toBe(true);
  });

  it("reports a session that is gone when it attaches", async () => {
    const onSessionError = vi.fn();
    api.terminalAttach.mockRejectedValueOnce({ code: "not_found", message: "not found" });
    render(<TerminalView sessionId="gone" onSessionError={onSessionError} />);
    await waitFor(() => expect(onSessionError).toHaveBeenCalled());
    const [error, call] = onSessionError.mock.calls[0] as [RavenError, string];
    expect(error).toBeInstanceOf(RavenError);
    expect(error.code).toBe("not_found");
    expect(call).toBe("attach");
  });

  it("says so when a lock's wipe left the session no screen, until its output shows again (RAV-83)", async () => {
    api.terminalAttach.mockImplementationOnce(async (id: string, out: Output) => {
      calls.push(`attach ${id}`);
      outputs.push(out);
      return { id, attach: 1, markSecret: "0f3c", blank: true };
    });
    await mount("s1");
    const notice = "Raven couldn't redraw this terminal. Output from here on will show.";
    expect(await screen.findByRole("status")).toHaveTextContent(notice);
    act(() => outputs[0](new Uint8Array(bytes("new output"))));
    await waitFor(() => expect(screen.queryByText(notice)).not.toBeInTheDocument());
    expect(terms[0].written.map((b) => [...b])).toEqual([bytes("new output")]);
  });

  it("ends the pane when a write finds the session gone, and sends nothing more", async () => {
    const onSessionError = vi.fn();
    await mount("s1", { onSessionError });
    await waitFor(() => expect(observed).toHaveLength(1));
    act(() => outputs[0](new Uint8Array(bytes("earlier output"))));
    api.terminalWrite.mockRejectedValueOnce({ code: "not_found", message: "not found" });
    act(() => terms[0].data[0]("a"));
    await waitFor(() => expect(screen.getByText("This session has ended")).toBeInTheDocument());
    const [error, call] = onSessionError.mock.calls[0] as [RavenError, string];
    expect([error.code, call]).toEqual(["not_found", "write"]);
    expect(screen.getByRole("status")).toHaveTextContent("This session has ended");
    // Later keys and sizes are dropped.
    act(() => {
      terms[0].data[0]("b");
      terms[0].binary[0]("c");
    });
    h.proposed = { cols: 100, rows: 40 };
    act(() => observed[0]());
    await new Promise((r) => setTimeout(r, 0));
    expect(sent()).toEqual([["s1", "a"]]);
    expect(calls.filter((c) => c.startsWith("resize"))).toEqual(["resize s1 120x30"]);
    // The grid still fits the pane, and the output stays drawn.
    expect(terms[0].cols).toBe(100);
    expect(terms[0].disposed).toBe(false);
    expect(terms[0].written.map((b) => [...b])).toEqual([bytes("earlier output")]);
  });

  it("drops keys that were waiting when the session was found gone", async () => {
    await mount();
    let fail!: () => void;
    api.terminalWrite.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = () => reject({ code: "not_found", message: "not found" }))),
    );
    act(() => {
      terms[0].data[0]("a");
      terms[0].data[0]("b");
    });
    fail();
    await waitFor(() => expect(screen.getByText("This session has ended")).toBeInTheDocument());
    expect(sent()).toEqual([["s1", "a"]]);
  });

  it("ends the pane when it attaches to a session that is gone", async () => {
    api.terminalAttach.mockRejectedValueOnce({ code: "not_found", message: "not found" });
    render(<TerminalView sessionId="gone" />);
    expect(await screen.findByText("This session has ended")).toBeInTheDocument();
    // The notice takes a row from the screen, so the grid refits to leave it room, and sends no size.
    await waitFor(() => expect(observed).toHaveLength(1));
    h.proposed = { cols: 120, rows: 29 };
    act(() => observed[0]());
    expect(terms[0].rows).toBe(29);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((c) => c.startsWith("resize"))).toEqual(["resize gone 120x30"]);
  });

  it("ends the pane when a resize finds the session gone", async () => {
    api.terminalResize.mockRejectedValueOnce({ code: "not_found", message: "not found" });
    await mount();
    expect(await screen.findByText("This session has ended")).toBeInTheDocument();
  });

  it("reports any other failed write and still sends the next keys", async () => {
    const onSessionError = vi.fn();
    await mount("s1", { onSessionError });
    api.terminalWrite.mockRejectedValueOnce({ code: "io", message: "pty" });
    act(() => terms[0].data[0]("a"));
    await waitFor(() => expect(onSessionError).toHaveBeenCalled());
    const [error, call] = onSessionError.mock.calls[0] as [RavenError, string];
    expect([error.code, call]).toEqual(["io", "write"]);
    act(() => terms[0].data[0]("b"));
    await waitFor(() => expect(sent()).toEqual([["s1", "a"], ["s1", "b"]]));
    expect(screen.queryByText("This session has ended")).toBeNull();
  });

  it("starts live again when moved to another session", async () => {
    api.terminalAttach.mockRejectedValueOnce({ code: "not_found", message: "not found" });
    const view = render(<TerminalView sessionId="gone" />);
    await screen.findByText("This session has ended");
    view.rerender(<TerminalView sessionId="s2" />);
    await waitFor(() => expect(calls).toContain("attach s2"));
    expect(screen.queryByText("This session has ended")).toBeNull();
    act(() => terms[1].data[0]("a"));
    await waitFor(() => expect(sent()).toEqual([["s2", "a"]]));
  });

  it("reports a failed resize", async () => {
    const onSessionError = vi.fn();
    api.terminalResize.mockRejectedValueOnce({ code: "io", message: "pty" });
    await mount("s1", { onSessionError });
    expect(onSessionError.mock.calls[0][1]).toBe("resize");
  });

  /** Clicks a link the web-links addon found in the output. */
  const clickLink = (uri: string) =>
    act(async () => (linkHandlers[0] as (e: MouseEvent, uri: string) => void)(new MouseEvent("click"), uri));

  it("copies a clicked link exactly as the output shows it, confirms it, and opens nothing", async () => {
    await mount();
    expect(linkHandlers).toHaveLength(1);
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const url = "http://10.0.0.1:8080/a%20b/?q=1&x=%2e#frag";
    await clickLink(url);
    expect(clipboard.copyPlain).toHaveBeenCalledWith(url);
    expect(clipboard.copySecret).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(`Copied ${url}`);
  });

  it("copies a link with a username and password as a secret, exactly as shown, and hides the password in its notice", async () => {
    await mount();
    // The real addon links this whole: its regex stops at `!` but not at `%21`, and its check passes the userinfo.
    const url = "http://admin:Winter%212026@192.0.2.5:8080/manager/html";
    await clickLink(url);
    expect(clipboard.copySecret).toHaveBeenCalledWith(url);
    expect(clipboard.copyPlain).not.toHaveBeenCalled();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(`Copied http://admin:${MASK}@192.0.2.5:8080/manager/html`);
    expect(status).not.toHaveTextContent("Winter");
  });

  it("copies a link with only a username as a secret too", async () => {
    await mount();
    await clickLink("http://admin@192.0.2.5/");
    expect(clipboard.copySecret).toHaveBeenCalledWith("http://admin@192.0.2.5/");
    expect(clipboard.copyPlain).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Copied http://admin@192.0.2.5/");
  });

  it("copies https links too", async () => {
    await mount();
    await clickLink("https://forge.example.test/login");
    expect(clipboard.copyPlain).toHaveBeenCalledWith("https://forge.example.test/login");
  });

  it("copies nothing but http(s) links", async () => {
    await mount();
    for (const uri of ["file:///etc/passwd", "javascript:alert(1)", "obsidian://open?vault=x", "ftp://10.0.0.1/", "ftp://user:pass@192.0.2.5/"]) {
      await clickLink(uri);
    }
    expect(clipboard.copyPlain).not.toHaveBeenCalled();
    expect(clipboard.copySecret).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("clears the confirmation after the copy tick", async () => {
    await mount();
    vi.useFakeTimers();
    try {
      await clickLink("http://10.0.0.1/");
      expect(screen.getByRole("status")).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1200));
      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no confirmation when the copy fails", async () => {
    await mount();
    clipboard.copyPlain.mockRejectedValueOnce(new Error("denied"));
    await clickLink("http://10.0.0.1/");
    expect(screen.queryByRole("status")).toBeNull();
  });


  it("gives its owner focus, find and the drawn screen", async () => {
    const ref = createRef<TerminalHandle>();
    await mount("s1", { ref });
    ref.current!.focus();
    expect(terms[0].focus).toHaveBeenCalled();
    expect(ref.current!.findNext("root")).toBe(true);
    expect(findNext).toHaveBeenCalledWith("root", undefined);
    // How find highlights matches is its own issue: the handle doesn't take match decorations.
    // @ts-expect-error decorations are not a find option
    ref.current!.findNext("root", { decorations: { matchOverviewRuler: "#c6ff00" } });
    expect(ref.current!.serialize()).toBe("SCREEN");
  });
});

describe("TerminalView: Capture's feedback (design spec §2.3, RAV-130)", () => {
  const SECRET = "raven_secret=0f3c";
  const enc = (text: string) => new TextEncoder().encode(text);
  const osc = (data: string) => `\x1b]133;${data}\x07`;
  /** Bytes the pane was sent past Rust's redraw: where Rust's offsets count from. */
  let sent = 0;
  /** Rust's output batch reaching the pane. */
  const send = (text: string) =>
    act(() => {
      outputs[0](enc(text));
      sent += enc(text).length;
    });
  /** The rows carrying a captured-line mark, top to bottom. */
  const marked = () =>
    terms[0].decorations.filter((d) => !d.disposed && d.el.classList.contains("terminal-view__mark")).map((d) => d.marker.line);
  /** Rust finished command `commandId` in the session, its signed marks where `shown` says. */
  const finish = (commandId: number, shown: { start: number | null; end: number } | null, over: Partial<FinishedEvent> = {}) =>
    act(() => {
      const event: FinishedEvent = {
        sessionId: "s1", engagementId: "e1", commandId, attach: shown ? 1 : null, outputStart: shown?.start ?? null, outputEnd: shown?.end ?? null, ...over,
      };
      for (const f of h.finished) f(event);
    });
  /** Capture filed or skipped command `commandId`, as the drain records it. */
  const record = (commandId: number, outcome: "filed" | "skipped" | "off" = "filed", sessionId = "s1") => {
    const base = { commandId, sessionId, engagementId: "e1" };
    const event: CaptureEvent =
      outcome === "filed"
        ? { ...base, outcome, entryId: `l${commandId}`, hostIds: ["h1"], summary: { wins: [], counts: ["3 services updated on zzweb01"], ticks: [] }, error: null }
        : { ...base, outcome: "skipped", reason: outcome === "off" ? "off" : "housekeeping" };
    act(() => useCaptureStore.getState().record(event));
  };
  /** Mounts a view and sends Rust's redraw, as attaching does. */
  async function live() {
    sent = 0;
    const view = await mount();
    act(() => outputs[0](enc("\x1bc")));
    return view;
  }
  /**
   * A command whose output fills rows `first` to `last`: Rust sends its bytes, and xterm.js parses its marks with the
   * cursor on those rows. `forged`, OSC 133 texts, is printed inside its output. Returns where Rust says its signed
   * marks end.
   */
  function runs(first: number, last: number, forged: string[] = []) {
    const c = osc(`C;cmdline_url=nmap;${SECRET}`);
    const d = osc(`D;0;${SECRET}`);
    const start = sent + enc(c).length;
    const body = `${forged.map(osc).join("")}${"x\r\n".repeat(last - first + 1)}`;
    const end = start + enc(body + d).length;
    send(`${c}${body}${d}`);
    terms[0].mark(`C;cmdline_url=nmap;${SECRET}`, first);
    // What xterm.js parses of the forged marks, inside the output.
    for (const data of forged) terms[0].mark(data, first);
    terms[0].mark(`D;0;${SECRET}`, last + 1);
    return { start, end };
  }

  it("marks each output row of a command Capture filed and floats the notice over the output", async () => {
    await live();
    const shown = runs(3, 5);
    finish(7, shown);
    expect(marked()).toEqual([]);
    record(7);
    expect(marked()).toEqual([3, 4, 5]);
    const notice = screen.getByRole("status");
    expect(notice).toHaveClass("terminal-view__notice");
    expect(notice.parentElement).toHaveClass("terminal-view__float");
    expect(notice).toHaveTextContent("3 services updated on zzweb01");
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("the first key typed into the pane takes the notice away, and the key still reaches the shell", async () => {
    setOs("mac");
    await live();
    finish(7, runs(1, 2));
    record(7);
    const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    // A lone modifier, a copy and Raven's own chords type nothing into the pane: the notice stays.
    for (const init of [{ key: "Shift", shiftKey: true }, { key: "AltGraph" }, { key: "Super" }, { key: "c", metaKey: true }, { key: "C", metaKey: true, shiftKey: true }]) {
      act(() => void terms[0].keyHandler!(key(init)));
      expect(screen.getByRole("status"), JSON.stringify(init)).toBeInTheDocument();
    }
    let toXterm = false;
    act(() => void (toXterm = terms[0].keyHandler!(key({ key: "l" }))));
    expect(toXterm).toBe(true);
    act(() => terms[0].data.forEach((f) => f("l")));
    await waitFor(() => expect(api.terminalWrite.mock.calls.map(([id, b]) => [id, new TextDecoder().decode(b)])).toEqual([["s1", "l"]]));
    expect(screen.queryByRole("status")).toBeNull();
    // Dismissed, not undone: the entry and its marks stay.
    expect(undo.undoCaptured).not.toHaveBeenCalled();
    expect(marked()).toEqual([1, 2]);
  });

  it("X dismisses the notice without a key to the shell, keeps the entry, and gives the pane focus", async () => {
    const user = userEvent.setup();
    await live();
    finish(7, runs(1, 2));
    record(7);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(undo.undoCaptured).not.toHaveBeenCalled();
    expect(marked()).toEqual([1, 2]);
    expect(terms[0].focus).toHaveBeenCalled();
    expect(api.terminalWrite).not.toHaveBeenCalled();
  });

  it("a dismissed notice stays gone when the pane remounts, and the next filed command shows its own", async () => {
    const user = userEvent.setup();
    const view = await live();
    finish(7, runs(1, 2));
    record(7);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    view.unmount();
    await mount();
    expect(screen.queryByRole("status")).toBeNull();
    record(8);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("pairs a command whose finish arrives before its bytes", async () => {
    await live();
    const c = osc(`C;${SECRET}`);
    const d = osc(`D;0;${SECRET}`);
    const start = sent + enc(c).length;
    const end = start + enc(`x\r\nx\r\n${d}`).length;
    finish(7, { start, end });
    send(`${c}x\r\nx\r\n${d}`);
    terms[0].mark(`C;${SECRET}`, 3);
    terms[0].mark(`D;0;${SECRET}`, 5);
    record(7);
    expect(marked()).toEqual([3, 4]);
  });

  it("marks the last row of output that didn't end with a newline, and nothing for a command that printed nothing", async () => {
    await live();
    const c = osc(`C;${SECRET}`);
    const d = osc(`D;0;${SECRET}`);
    let start = sent + enc(c).length;
    send(`${c}x\r\npartial${d}`);
    terms[0].mark(`C;${SECRET}`, 2);
    terms[0].mark(`D;0;${SECRET}`, 3, 7);
    finish(7, { start, end: sent });
    record(7);
    expect(marked()).toEqual([2, 3]);
    start = sent + enc(c).length;
    send(`${c}${d}`);
    terms[0].mark(`C;${SECRET}`, 5);
    terms[0].mark(`D;0;${SECRET}`, 5);
    finish(8, { start, end: sent });
    record(8);
    expect(marked()).toEqual([2, 3]);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("Undo removes the entry, the marks and the notice, gives the pane focus, and the notice before doesn't come back", async () => {
    const user = userEvent.setup();
    await live();
    finish(6, runs(1, 2));
    record(6);
    finish(7, runs(4, 6));
    record(7);
    expect(marked()).toEqual([1, 2, 4, 5, 6]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo.undoCaptured).toHaveBeenCalledWith(expect.anything(), "e1", "l7");
    await waitFor(() => expect(marked()).toEqual([1, 2]));
    expect(screen.queryByRole("status")).toBeNull();
    expect(terms[0].focus).toHaveBeenCalled();
    expect(api.terminalWrite).not.toHaveBeenCalled();
  });

  it("a failed Undo keeps the notice and the marks", async () => {
    const user = userEvent.setup();
    undo.undoCaptured.mockRejectedValueOnce(new RavenError("io", "disk full"));
    await live();
    finish(7, runs(1, 2));
    record(7);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    expect(marked()).toEqual([1, 2]);
  });

  it("keeps a filed command's marks after the capture store lets its event go", async () => {
    await live();
    finish(7, runs(1, 2));
    record(7);
    // 200 more commands finish elsewhere: the store keeps only the newest.
    for (let i = 0; i < 200; i++) record(1000 + i, "skipped", "s9");
    expect(useCaptureStore.getState().events.some((e) => e.commandId === 7)).toBe(false);
    expect(marked()).toEqual([1, 2]);
  });

  it("a skipped command (cd, a typo) shows neither, and takes the last command's notice away", async () => {
    await live();
    finish(6, runs(1, 2));
    record(6);
    finish(7, runs(4, 4));
    record(7, "skipped");
    expect(marked()).toEqual([1, 2]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("with Capture off for the engagement, a finished command shows neither", async () => {
    await live();
    finish(7, runs(1, 3));
    record(7, "off");
    expect(marked()).toEqual([]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("marks only the rows between the signed marks Rust named, whatever target output prints inside them", async () => {
    await live();
    const forged = ["C;cmdline_url=id;raven_secret=forged", "D;0;raven_secret=forged", "D;0", `A;${SECRET}`];
    finish(7, runs(2, 6, forged));
    record(7);
    expect(marked()).toEqual([2, 3, 4, 5, 6]);
  });

  it("a forged block before a command, with the pane mounted mid-command, never takes its place or ends its marks", async () => {
    await live();
    // The real 133;C was in the redraw. Target output prints a forged block, then the real command ends.
    const forged = `${osc(`C;${SECRET}`)}x\r\n${osc(`D;0;${SECRET}`)}`;
    send(forged);
    terms[0].mark(`C;${SECRET}`, 1);
    terms[0].mark(`D;0;${SECRET}`, 2);
    const d = osc(`D;0;${SECRET}`);
    send(`y\r\n${d}`);
    terms[0].mark(`D;0;${SECRET}`, 3);
    finish(6, { start: null, end: sent });
    record(6);
    expect(marked()).toEqual([]);
    expect(screen.getByRole("status")).toBeInTheDocument();
    // The next command is marked on its own rows.
    finish(7, runs(5, 6));
    record(7);
    expect(marked()).toEqual([5, 6]);
  });

  it("no number of forged marks inside a command crowds out its real ones: past both limits, in one batch", async () => {
    await live();
    // A hostile file `cat` prints: well past PLACES_KEPT and past the old 1,024-mark queue, all in one batch, with no
    // secret, a wrong one, and the right one's option given twice.
    const kinds = ["C;raven_secret=x", "D;0;raven_secret=x", "C", "D;0", `C;${SECRET};${SECRET}`];
    const forged = Array.from({ length: Math.max(PLACES_KEPT, 1024) * 2 }, (_, i) => kinds[i % kinds.length]!);
    finish(7, runs(2, 6, forged));
    record(7);
    expect(marked()).toEqual([2, 3, 4, 5, 6]);
    // Every forged mark was parsed, and none kept a place: the only markers are the block's start and end and its five
    // rows'.
    expect(terms[0].markers.filter((m) => !m.isDisposed)).toHaveLength(7);
  });

  it("holds output until the attach says which marks are Raven's, then draws it in order", async () => {
    let release!: (v: { id: string; attach: number; markSecret: string; blank: boolean }) => void;
    api.terminalAttach.mockImplementationOnce(async (_id: string, out: Output) => {
      outputs.push(out);
      out(enc("\x1bcredraw"));
      return new Promise((r) => (release = r));
    });
    sent = 0;
    await mount();
    act(() => outputs[0](enc("live")));
    expect(terms[0].written).toHaveLength(0);
    await act(async () => release({ id: "s1", attach: 1, markSecret: "0f3c", blank: false }));
    expect(terms[0].written.map((b) => new TextDecoder().decode(b))).toEqual(["\x1bcredraw", "live"]);
  });

  it("a command that finished during the redraw doesn't take the next command's rows", async () => {
    await mount();
    sent = 0;
    // Finished as Rust took the redraw: it names no offsets in this pane.
    finish(5, null);
    act(() => outputs[0](enc("\x1bc")));
    finish(7, runs(3, 4));
    record(5);
    record(7);
    expect(marked()).toEqual([3, 4]);
  });

  it("marks only its own session's commands and its own attach's", async () => {
    await live();
    const shown = runs(3, 4);
    finish(9, shown, { sessionId: "s2" });
    finish(8, shown, { attach: 2 });
    record(9, "filed", "s2");
    record(8);
    expect(marked()).toEqual([]);
  });

  it("waits for a full-screen program to leave before marking", async () => {
    await live();
    finish(7, runs(1, 2));
    terms[0].buffer.active.type = "alternate";
    record(7);
    expect(marked()).toEqual([]);
    terms[0].buffer.active.type = "normal";
    act(() => terms[0].bufferChanged.forEach((f) => f()));
    expect(marked()).toEqual([1, 2]);
  });

  it("the vault locking takes the marks and the notice away", async () => {
    await live();
    finish(7, runs(1, 2));
    record(7);
    act(() => useCaptureStore.getState().reset());
    expect(marked()).toEqual([]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("lets go of its marks and stops listening on unmount", async () => {
    const view = await live();
    finish(7, runs(1, 2));
    record(7);
    runs(4, 5);
    view.unmount();
    expect(terms[0].decorations.every((d) => d.disposed)).toBe(true);
    expect(terms[0].markers.every((m) => m.isDisposed)).toBe(true);
    expect(h.finished).toHaveLength(0);
  });

  it("lets ⌘⇧C through to Raven, so Capture toggles from inside the pane", async () => {
    await mount();
    const key = new KeyboardEvent("keydown", { key: "C", code: "KeyC", metaKey: true, shiftKey: true });
    expect(terms[0].keyHandler?.(key)).toBe(false);
  });
});

describe("TerminalView: key routing (FR-18, design spec §3.2, RAV-88)", () => {
  const key = (init: KeyboardEventInit, type = "keydown") => new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  /** What xterm.js is told, and whether the key went on past the pane. */
  const press = (e: KeyboardEvent) => ({ toXterm: terms[0].keyHandler!(e), bubbles: !e.cancelBubble, prevented: e.defaultPrevented });
  let readText: ReturnType<typeof vi.fn<() => Promise<string>>>;

  beforeEach(() => {
    readText = vi.fn(async () => "id\nwhoami");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
  });

  it("gives the shell its keys and stops them in the pane, so none of Raven's listeners hears one", async () => {
    await mount();
    for (const os of ["mac", "linux"] as const) {
      setOs(os);
      for (const init of [{ key: "a" }, { key: "A", shiftKey: true }, { key: "1" }, { key: "?" }, { key: "Escape" }, { key: "c", ctrlKey: true }, { key: "r", ctrlKey: true }, { key: "w", ctrlKey: true }, { key: "l", ctrlKey: true }]) {
        expect(press(key(init)), `${os} ${JSON.stringify(init)}`).toEqual({ toXterm: true, bubbles: false, prevented: false });
      }
    }
  });

  it("lets Raven's chords through to the window, untouched", async () => {
    await mount();
    for (const init of [{ key: "k", metaKey: true }, { key: "l", metaKey: true }, { key: "w", metaKey: true }, { key: "`", code: "Backquote", ctrlKey: true }, { key: "M", code: "KeyM", ctrlKey: true, shiftKey: true }]) {
      expect(press(key(init)), JSON.stringify(init)).toEqual({ toXterm: false, bubbles: true, prevented: false });
    }
    setOs("linux");
    for (const init of [{ key: "K", ctrlKey: true, shiftKey: true }, { key: "L", ctrlKey: true, shiftKey: true }, { key: "l", ctrlKey: true, altKey: true }]) {
      expect(press(key(init)), JSON.stringify(init)).toEqual({ toXterm: false, bubbles: true, prevented: false });
    }
  });

  it("a capture-phase handler and the shell never both get a key: Ctrl+Shift+\\ flips the split, Ctrl+\\ is SIGQUIT", async () => {
    // FindingSplit's ⌘\ and NotesPanel's ⌘E are window capture listeners: they hear a pane's keys before xterm.js.
    const view = await mount();
    setOs("linux");
    const acted: string[] = [];
    const onKey = (e: KeyboardEvent) => {
      if (matches(SHORTCUTS.flipSplit, e)) acted.push("flip");
      if (matches(SHORTCUTS.notesScope, e)) acted.push("scope");
    };
    window.addEventListener("keydown", onKey, true);
    const input = document.createElement("textarea");
    view.container.querySelector(".terminal-view__screen")!.append(input);
    /** The key as it arrives: through the window's capture listeners, then to xterm.js's handler. */
    const typeInPane = (init: KeyboardEventInit) => {
      acted.length = 0;
      const e = key(init);
      input.dispatchEvent(e);
      return { acted: [...acted], toXterm: terms[0].keyHandler!(e) };
    };
    try {
      expect(typeInPane({ key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toEqual({ acted: ["flip"], toXterm: false });
      expect(typeInPane({ key: "\\", code: "Backslash", ctrlKey: true })).toEqual({ acted: [], toXterm: true });
      expect(typeInPane({ key: "E", code: "KeyE", ctrlKey: true, shiftKey: true })).toEqual({ acted: ["scope"], toXterm: false });
      expect(typeInPane({ key: "e", code: "KeyE", ctrlKey: true })).toEqual({ acted: [], toXterm: true });
    } finally {
      window.removeEventListener("keydown", onKey, true);
    }
  });

  it("⌘C copies the selection, and copies nothing without one", async () => {
    await mount();
    terms[0].selection = "10.0.0.5  open  445";
    expect(press(key({ key: "c", metaKey: true }))).toEqual({ toXterm: false, bubbles: false, prevented: true });
    expect(clipboard.copyPlain).toHaveBeenCalledWith("10.0.0.5  open  445");
    terms[0].selection = "";
    press(key({ key: "c", metaKey: true }));
    expect(clipboard.copyPlain).toHaveBeenCalledTimes(1);
  });

  it("⌘V is left to the webview, whose paste event xterm.js pastes as bracketed paste", async () => {
    await mount();
    expect(press(key({ key: "v", metaKey: true }))).toEqual({ toXterm: true, bubbles: false, prevented: false });
    expect(readText).not.toHaveBeenCalled();
  });

  it("on Linux, Ctrl+Shift+C copies the selection and Ctrl+Shift+V pastes the clipboard as bracketed paste, once", async () => {
    await mount();
    setOs("linux");
    terms[0].selection = "root:x:0:0";
    expect(press(key({ key: "C", ctrlKey: true, shiftKey: true }))).toEqual({ toXterm: false, bubbles: false, prevented: true });
    expect(clipboard.copyPlain).toHaveBeenCalledWith("root:x:0:0");
    expect(press(key({ key: "V", ctrlKey: true, shiftKey: true }))).toEqual({ toXterm: false, bubbles: false, prevented: true });
    // xterm.js asks about the keyup as well: it pastes nothing more.
    press(key({ key: "V", ctrlKey: true, shiftKey: true }, "keyup"));
    await waitFor(() => expect(terms[0].pasted).toEqual(["id\nwhoami"]));
    expect(readText).toHaveBeenCalledTimes(1);
    // ^C and ^V without Shift are the shell's.
    expect(press(key({ key: "c", ctrlKey: true })).toXterm).toBe(true);
    expect(press(key({ key: "v", ctrlKey: true })).toXterm).toBe(true);
  });
});

describe("TerminalView paste (Send to terminal, design spec §2.2, RAV-89)", () => {
  async function mountWithHandle() {
    const ref = createRef<TerminalHandle>();
    await mount("s1", { ref });
    // The attach has replied once the observer watches the screen.
    await waitFor(() => expect(observed.length).toBeGreaterThan(0));
    return ref;
  }

  it("pastes into the attached session at once, through xterm.js's paste", async () => {
    const ref = await mountWithHandle();
    act(() => ref.current!.paste("nmap -p- 198.51.100.21"));
    await waitFor(() => expect(terms[0].pasted).toEqual(["nmap -p- 198.51.100.21"]));
  });

  it("holds a paste asked for before the session attached until it has", async () => {
    let attach!: () => void;
    api.terminalAttach.mockImplementationOnce((id: string, out: Output) => new Promise((r) => {
      outputs.push(out);
      attach = () => r({ id, attach: 1, markSecret: "0f3c", blank: false });
    }));
    const ref = createRef<TerminalHandle>();
    await mount("s1", { ref });
    act(() => ref.current!.paste("id"));
    await Promise.resolve();
    expect(terms[0].pasted).toEqual([]);
    await act(async () => attach());
    await waitFor(() => expect(terms[0].pasted).toEqual(["id"]));
  });

  it("for a new session, waits for the shell's prompt (bracketed paste on) before pasting", async () => {
    const ref = await mountWithHandle();
    act(() => ref.current!.paste("whoami", { waitForShell: true }));
    await Promise.resolve();
    expect(terms[0].pasted).toEqual([]);
    act(() => terms[0].prompt());
    await waitFor(() => expect(terms[0].pasted).toEqual(["whoami"]));
  });

  it("for a new session whose shell never turns bracketed paste on, pastes after SHELL_WAIT_MS", async () => {
    const ref = await mountWithHandle();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => ref.current!.paste("whoami", { waitForShell: true }));
      await act(async () => vi.advanceTimersByTime(SHELL_WAIT_MS - 1));
      expect(terms[0].pasted).toEqual([]);
      await act(async () => vi.advanceTimersByTime(1));
      expect(terms[0].pasted).toEqual(["whoami"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pastes nothing into a session found gone", async () => {
    api.terminalAttach.mockRejectedValueOnce(new RavenError("not_found", "no such session"));
    const ref = createRef<TerminalHandle>();
    await mount("s1", { ref });
    await screen.findByText("This session has ended");
    act(() => ref.current!.paste("id"));
    await Promise.resolve();
    expect(terms[0].pasted).toEqual([]);
  });
});
