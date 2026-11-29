import { act, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Output = (bytes: Uint8Array) => void;
type Size = { cols: number; rows: number };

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
    api: {
      terminalAttach: vi.fn(async (id: string, out: Output) => {
        state.calls.push(`attach ${id}`);
        state.outputs.push(out);
        return { id };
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
const clipboard = vi.hoisted(() => ({ copyPlain: vi.fn<(text: string) => Promise<void>>(async () => {}), copySecret: vi.fn() }));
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

import { TerminalView, type TerminalHandle } from "../../../features/terminal/TerminalView/TerminalView";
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
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => (f(), 1));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
});

/** Mounts a view and waits for it to attach. */
async function mount(sessionId = "s1", props: Partial<Parameters<typeof TerminalView>[0]> = {}) {
  const view = render(<TerminalView sessionId={sessionId} {...props} />);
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

  it("copies https links too", async () => {
    await mount();
    await clickLink("https://forge.example.test/login");
    expect(clipboard.copyPlain).toHaveBeenCalledWith("https://forge.example.test/login");
  });

  it("copies nothing but http(s) links", async () => {
    await mount();
    for (const uri of ["file:///etc/passwd", "javascript:alert(1)", "obsidian://open?vault=x", "ftp://10.0.0.1/"]) {
      await clickLink(uri);
    }
    expect(clipboard.copyPlain).not.toHaveBeenCalled();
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

  it("passes every key to the shell until key routing lands", async () => {
    await mount();
    expect(terms[0].keyHandler?.(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(true);
  });

  it("gives its owner focus, find and the drawn screen", async () => {
    const ref = createRef<TerminalHandle>();
    await mount("s1", { ref });
    ref.current!.focus();
    expect(terms[0].focus).toHaveBeenCalled();
    expect(ref.current!.findNext("root")).toBe(true);
    expect(findNext).toHaveBeenCalledWith("root", undefined);
    // Match decorations need xterm.js's proposed API, which is off: the handle doesn't take them.
    // @ts-expect-error decorations are not a find option
    ref.current!.findNext("root", { decorations: { matchOverviewRuler: "#c6ff00" } });
    expect(ref.current!.serialize()).toBe("SCREEN");
  });
});
