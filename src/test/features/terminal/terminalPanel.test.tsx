import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../../App";
import { setImported } from "../../../engines/library/store";
import { useLogEntryStore } from "../../../features/capture/useLogEntryStore";
import { resetNotesStore } from "../../../features/notes/useNotesStore";
import {
  focusedSession,
  PANEL_HEIGHT_KEY,
  PANEL_MINIMIZED_KEY,
  PANEL_SHOWN_KEY,
  SPLIT_SESSIONS_KEY,
  SPLIT_WIDTH_KEY,
  useTerminalPanelStore,
} from "../../../features/terminal/useTerminalPanelStore";
import { usePaletteStore } from "../../../features/palette/usePaletteStore";
import { useEditorTabsStore } from "../../../features/workspace/useEditorTabsStore";
import { useExplorerStore } from "../../../features/workspace/useExplorerStore";
import { useNotificationStore } from "../../../features/workspace/useNotificationStore";
import { useTargetStore } from "../../../features/workspace/useTargetStore";
import { api } from "../../../lib/api";
import { makeQueryClient } from "../../../lib/queryClient";
import { setOs, SHORTCUTS } from "../../../lib/shortcuts";
import { usePageShortcutsStore } from "../../../ui/pageShortcuts";
import type { Engagement } from "../../../types/engagement";
import { RavenError } from "../../../types/errors";
import type { Host } from "../../../types/host";
import type { LogEntry } from "../../../types/log";
import type { SessionInfo } from "../../../types/terminal";

// xterm.js draws to a canvas jsdom doesn't have, so it is faked as far as focus and keys go: like the real one, it
// takes keys in a hidden textarea, and a key its custom handler accepts is handled there and goes no further.
const h = vi.hoisted(() => {
  class FakeTerminal {
    cols = 80;
    rows = 24;
    textarea: HTMLTextAreaElement | null = null;
    keyHandler: (e: KeyboardEvent) => boolean = () => true;
    typed: string[] = [];
    /** What was pasted into the shell (Send to terminal), as xterm.js's `paste` was given it. */
    pasted: string[] = [];
    modes = { bracketedPasteMode: true };
    paste(text: string) {
      this.pasted.push(text);
    }
    onWriteParsed() {
      return { dispose() {} };
    }
    loadAddon() {}
    open(el: HTMLElement) {
      const textarea = document.createElement("textarea");
      textarea.className = "xterm-helper-textarea";
      textarea.addEventListener("keydown", (e) => {
        if (!this.keyHandler(e)) return;
        // A modifier on its own types nothing.
        if (!["Control", "Shift", "Alt", "Meta"].includes(e.key)) this.typed.push(e.key);
        e.preventDefault();
        e.stopPropagation();
      });
      el.append(textarea);
      this.textarea = textarea;
    }
    focus() {
      this.textarea?.focus();
    }
    write() {}
    dispose() {
      this.textarea?.remove();
    }
    attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }
    // What the captured-line marks use; no output arrives here, so they mark nothing.
    parser = { registerOscHandler: () => ({ dispose() {} }) };
    buffer = { active: { type: "normal", cursorX: 0, cursorY: 0, baseY: 0 }, onBufferChange: () => ({ dispose() {} }) };
    registerMarker() {
      return { line: 0, isDisposed: false, dispose() {} };
    }
    registerDecoration() {
      return undefined;
    }
    onData() {}
    onBinary() {}
    onResize() {
      return { dispose() {} };
    }
    // What the Arsenal suggestion listens to; no prompt is drawn here, so it shows nothing.
    onCursorMove() {
      return { dispose() {} };
    }
    onScroll() {
      return { dispose() {} };
    }
  }
  return { FakeTerminal, terms: [] as FakeTerminal[] };
});

vi.mock("@xterm/xterm", () => ({
  Terminal: class extends h.FakeTerminal {
    constructor() {
      super();
      h.terms.push(this);
    }
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { proposeDimensions() { return undefined; } fit() {} } }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: class {} }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock("../../../lib/api");
// jsdom draws no canvas: the pane's image is a stand-in, and which pane's screen it was taken of is recorded.
const shots = vi.hoisted(() => ({ screens: [] as HTMLElement[] }));
vi.mock("../../../features/terminal/paneImage", () => ({
  paneImage: async (_term: unknown, screen: HTMLElement) => {
    shots.screens.push(screen);
    return new Blob(["png"], { type: "image/png" });
  },
}));
// The workspace shell, as `npm run tauri:overhaul` runs it.
vi.mock("../../../lib/shell", () => ({ WORKSPACE_SHELL: true, readWorkspaceShell: () => true }));
const m = vi.mocked(api, true);

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

// Synthetic fixtures only (RFC 5737 addresses, invented names).
const E1: Engagement = {
  id: "e1", name: "Lab Zz", kind: "lab", client: null, subLabel: null, scopeCidrs: ["198.51.100.0/24"],
  domain: null, startsAt: null, endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active",
  createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const E2: Engagement = { ...E1, id: "e2", name: "Lab Yy", captureOn: false };
/** Each engagement's Capture setting, as the vault holds it. */
let captureOn: Record<string, boolean> = {};
const host = (id: string, name: string, ip: string): Host => ({
  id, engagementId: "e1", name, ip, os: null, boardColumn: "information-gathering", boardManual: false,
  dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: "none", createdAt: 1, updatedAt: 1,
});
const WEB = host("h1", "zzweb01", "198.51.100.21");
const DB = host("h2", "zzdb02", "198.51.100.22");
/** A long name, labelled by its first DNS label (README, Owner overrides, host names). */
const LONG = host("h3", "zzweb-portal-dmz-frontend-01.dmz.zz.test", "198.51.100.23");
const LONG_SHORT = "zzweb-portal-dmz-frontend-01";

/** Rust's sessions, as the session manager holds them: per engagement, oldest first. */
let rust: SessionInfo[] = [];
let logged: LogEntry[] = [];
let seq = 0;

const nav: { to: NavigateFunction } = { to: () => undefined };
function GrabRouter() {
  const navigate = useNavigate();
  useEffect(() => {
    nav.to = navigate;
  });
  return null;
}

async function mount(path: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <App />
        <GrabRouter />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Search commands, cards, this engagement, the Manual" });
}

const go = (to: string) => act(() => void nav.to(to));
const panel = () => screen.queryByRole("region", { name: "Terminal" });
const terminals = () => screen.findByRole("tablist", { name: "Terminals" });
/** The terminal tabs' labels, in order, with the selected one marked. */
async function termTabs(): Promise<string[]> {
  return within(await terminals()).getAllByRole("tab").map((t) => (t.getAttribute("aria-selected") === "true" ? `[${t.textContent}]` : t.textContent ?? ""));
}
const editorTabs = async () =>
  within(await screen.findByRole("tablist", { name: "Open editors" })).getAllByRole("tab").map((t) => t.textContent);
const paneInput = () => panel()?.querySelector<HTMLTextAreaElement>("textarea.xterm-helper-textarea") ?? null;
const toggleKey = "{Control>}[Backquote]{/Control}";
const newKey = "{Control>}{Shift>}[Backquote]{/Shift}{/Control}";

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  h.terms.length = 0;
  rust = [];
  seq = 0;
  useTerminalPanelStore.getState().reset();
  useTerminalPanelStore.setState({ shown: false, height: 360, splitWidth: 320, maximized: false, minimized: {} });
  useEditorTabsStore.getState().reset();
  useTargetStore.getState().reset();
  useExplorerStore.getState().reset();
  useLogEntryStore.getState().reset();
  resetNotesStore();
  usePaletteStore.getState().close();
  setImported({ commands: [], cards: [] });
  m.settingsGet.mockResolvedValue({
    autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "192.0.2.10", listenerPort: "4444", kaliUser: "kali",
    windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [],
  });
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  captureOn = { e1: E1.captureOn, e2: E2.captureOn };
  const withCapture = (e: Engagement): Engagement => ({ ...e, captureOn: captureOn[e.id]! });
  m.engagementGet.mockImplementation(async (id) => withCapture(id === "e2" ? E2 : E1));
  m.engagementsList.mockImplementation(async () => [withCapture(E1), withCapture(E2)]);
  m.engagementSetCapture.mockImplementation(async (id, on) => {
    captureOn[id] = on;
    return withCapture(id === "e2" ? E2 : E1);
  });
  m.engagementsProgress.mockResolvedValue({});
  m.hostsList.mockImplementation(async (id) => (id === "e1" ? [WEB, DB] : []));
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  m.servicesList.mockResolvedValue([]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.logList.mockResolvedValue([]);
  m.tunnelsList.mockResolvedValue([]);
  m.hopsList.mockResolvedValue([]);
  m.subnetsList.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.checklistPut.mockResolvedValue([]);
  m.credentialsList.mockResolvedValue([]);
  m.credAttemptsList.mockResolvedValue([]);
  m.usernamesList.mockResolvedValue([]);
  m.accessGrantsList.mockResolvedValue([]);
  m.payloadBuildsList.mockResolvedValue([]);
  m.findingsList.mockResolvedValue([]);
  m.notesList.mockResolvedValue([]);
  m.ruledOutList.mockResolvedValue([]);
  m.terminalList.mockImplementation(async (engagementId) => rust.filter((s) => s.engagementId === engagementId));
  m.terminalSpawn.mockImplementation(async (engagementId, hostId) => {
    const hostName = [WEB, DB, LONG].find((x) => x.id === hostId)?.name ?? null;
    const info: SessionInfo = { id: `t${++seq}`, engagementId, hostId, hostName, cwd: "/tmp/zz", shell: "/bin/zsh" };
    rust.push(info);
    return info;
  });
  m.terminalAttach.mockImplementation(async (sessionId) => {
    const info = rust.find((s) => s.id === sessionId);
    if (!info) throw new RavenError("not_found", "no such session");
    return { ...info, attach: 1, markSecret: "0f3c", blank: false };
  });
  m.terminalResize.mockResolvedValue(null);
  shots.screens.length = 0;
  useNotificationStore.getState().reset();
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:shot"), revokeObjectURL: vi.fn() });
// The log as the vault holds it: a screenshot's save adds to it, so its file name is taken from then on.
  logged = [];
  m.logList.mockImplementation(async () => [...logged]);
  m.logCreate.mockImplementation(async (engagementId, input) => {
    const entry = {
      ...input,
      id: `shot${logged.length + 1}`,
      engagementId,
      kind: "screenshot",
      at: Date.now(),
      titleEdited: false,
      content: { ...input.content, attachmentId: "a1" },
    } as unknown as LogEntry;
    logged.push(entry);
    return entry;
  });
  // The checklist sync a saved entry runs (GLOSSARY.md, entry change): nothing to tick.
  m.checklistApplyEntryTicks.mockResolvedValue([]);
  m.checklistApplyFacts.mockResolvedValue([]);
  m.checklistApplyCover.mockResolvedValue([]);
  m.terminalWrite.mockResolvedValue(null);
  m.terminalClose.mockImplementation(async (sessionId) => {
    rust = rust.filter((s) => s.id !== sessionId);
    return null;
  });
});

describe("terminal panel (design spec §2.3)", () => {
  it("is hidden until shown, and opens nothing while hidden", async () => {
    await mount("/e/e1/h/h1");
    await editorTabs();
    expect(panel()).toBeNull();
    expect(m.terminalList).not.toHaveBeenCalled();
    expect(m.terminalSpawn).not.toHaveBeenCalled();
  });

  it("lists its keys as the Shortcuts popover's Terminal group, in a column of its own, only while it shows (§6.6)", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await editorTabs();
    const group = () => usePageShortcutsStore.getState().surfaces.find((g) => g.title === "Terminal");
    expect(group()).toBeUndefined();
    await user.keyboard(toggleKey);
    await waitFor(() => expect(group()?.column).toBe("own"));
    expect(group()!.hints.map((h) => h.label)).toEqual([
      "hide terminal", "new terminal", "maximize terminal", "Session Capture", "screenshot pane", "close split pane",
    ]);
    await user.keyboard(toggleKey);
    await waitFor(() => expect(group()).toBeUndefined());
  });

  it("^` shows it with a session pinned to the Target, labelled with its host, and focuses its pane", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await editorTabs();
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);
    expect(m.terminalSpawn.mock.calls[0]!.slice(0, 2)).toEqual(["e1", "h1"]);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    expect(screen.getByRole("tabpanel", { name: "zzweb01" })).toBeInTheDocument();
  });

  it("New terminal opens another pinned to the Target; a click or the arrows switch; ^⇧` opens one from the pane", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.click(await screen.findByRole("button", { name: "Terminals" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await go("/e/e1/h/h2");
    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]));
    expect(m.terminalSpawn.mock.calls[1]!.slice(0, 2)).toEqual(["e1", "h2"]);

    await user.click(within(await terminals()).getByRole("tab", { name: "zzweb01" }));
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    await user.keyboard("{ArrowRight}");
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]);

    // From inside the pane: xterm.js lets ^⇧` through to Raven rather than typing it.
    act(() => (paneInput() as HTMLElement).focus());
    await user.keyboard(newKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "zzdb02", "[zzdb02]"]));
    expect(h.terms.at(-2)!.typed).toEqual([]);
    // Each pane only ever attaches; none of this closed a session.
    expect(m.terminalClose).not.toHaveBeenCalled();
  });

  it("closing a tab ends its session and selects its neighbour; closing the last hides the panel", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await user.keyboard(newKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzweb01]"]));

    const closeButtons = () => within(panel()!).getAllByRole("button", { name: "Close zzweb01" });
    await user.click(closeButtons()[1]!);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    expect(m.terminalClose).toHaveBeenCalledWith("t2");
    await user.click(closeButtons()[0]!);
    expect(m.terminalClose).toHaveBeenCalledWith("t1");
    await waitFor(() => expect(panel()).toBeNull());
    expect(rust).toEqual([]);
  });

  it("a session found gone when closed still loses its tab", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await user.keyboard(newKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzweb01]"]));
    m.terminalClose.mockRejectedValueOnce(new RavenError("not_found", "no such session"));
    await user.click(within(panel()!).getAllByRole("button", { name: "Close zzweb01" })[1]!);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    expect(within(panel()!).queryByRole("alert")).toBeNull();
  });

  it("hiding, showing, switching pages and switching engagements end no session; each engagement shows only its own", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));

    await user.click(within(panel()!).getByRole("button", { name: "Hide terminal" }));
    expect(panel()).toBeNull();
    await go("/e/e1/s/log");
    await user.click(screen.getByRole("button", { name: "Terminals" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));

    // Another engagement: its own sessions, none yet, so one opens, pinned to the engagement alone (no Target there).
    await go("/e/e2");
    await waitFor(async () => expect(await termTabs()).toEqual(["[zsh]"]));
    expect(m.terminalSpawn.mock.calls.at(-1)!.slice(0, 2)).toEqual(["e2", null]);
    await go("/e/e1/h/h1");
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    expect(m.terminalClose).not.toHaveBeenCalled();
    expect(rust.map((s) => s.id)).toEqual(["t1", "t2"]);
  });

  it("^` from the page focuses the shown pane; from the pane it hides the panel and gives focus back", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    const editorTab = within(await screen.findByRole("tablist", { name: "Open editors" })).getByRole("tab", { name: "zzweb01" });
    act(() => editorTab.focus());
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    await user.keyboard(toggleKey);
    expect(panel()).toBeNull();
    expect(editorTab).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Terminals" }));
    await terminals();
    act(() => editorTab.focus());
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    expect(panel()).not.toBeNull();
    // ^` never reached the shell.
    expect(h.terms.flatMap((t) => t.typed)).toEqual([]);
  });

  it("hiding a maximized panel from the pane gives focus back to the editor tab, back in view", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    const editorTab = within(await screen.findByRole("tablist", { name: "Open editors" })).getByRole("tab", { name: "zzweb01" });
    act(() => editorTab.focus());
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    act(() => useTerminalPanelStore.getState().toggleMaximized());
    const work = document.querySelector(".workspace-shell__work")!;
    expect(work).toHaveClass("workspace-shell__work--terminal-max");
    // jsdom applies no stylesheet, so record whether the editor was still hidden (display: none) when focus moved.
    const hiddenWhenFocused: boolean[] = [];
    editorTab.addEventListener("focus", () => hiddenWhenFocused.push(work.classList.contains("workspace-shell__work--terminal-max")));
    await user.keyboard(toggleKey);
    expect(panel()).toBeNull();
    expect(editorTab).toHaveFocus();
    expect(hiddenWhenFocused).toEqual([false]);
  });

  it("the rail's Terminals item gives focus back too, when a click leaves focus in the pane (WKWebView)", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    const editorTab = within(await screen.findByRole("tablist", { name: "Open editors" })).getByRole("tab", { name: "zzweb01" });
    act(() => editorTab.focus());
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    // WKWebView doesn't focus a clicked button, so the click lands with focus still in the pane.
    fireEvent.click(screen.getByRole("button", { name: "Terminals" }));
    expect(panel()).toBeNull();
    expect(editorTab).toHaveFocus();
  });

  it("a last tab that fails to close stays, with the panel shown and the error in view", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    m.terminalClose.mockRejectedValueOnce(new RavenError("io", "hang-up failed"));
    await user.click(within(panel()!).getByRole("button", { name: "Close zzweb01" }));
    expect(await within(panel()!).findByRole("alert")).toHaveTextContent("Couldn't close the terminal: hang-up failed");
    expect(await termTabs()).toEqual(["[zzweb01]"]);
    expect(useTerminalPanelStore.getState().shown).toBe(true);
    expect(localStorage.getItem(PANEL_SHOWN_KEY)).toBe("1");
  });

  it("a lock while a close is out forgets the tabs but leaves the panel shown", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    let finish: () => void = () => {};
    m.terminalClose.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(null))));
    const closing = useTerminalPanelStore.getState().close("e1", "t1");
    act(() => useTerminalPanelStore.getState().reset());
    await act(async () => {
      finish();
      await closing;
    });
    expect(useTerminalPanelStore.getState().shown).toBe(true);
    expect(localStorage.getItem(PANEL_SHOWN_KEY)).toBe("1");
    expect(useTerminalPanelStore.getState().byEngagement.e1).toBeUndefined();
  });

  it("L typed in a focused terminal goes to the shell and doesn't open the log entry tab (RAV-80 review)", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    await user.keyboard("l");
    expect(h.terms.at(-1)!.typed).toEqual(["l"]);
    expect(await editorTabs()).toEqual(["zzweb01"]);
    expect(screen.queryByRole("region", { name: "New log entry" })).toBeNull();
  });

  it("the letter keys stay Raven's while the terminal's textarea isn't the target, even with xterm.js passing the key on", async () => {
    // Belt and braces for RAV-88: if xterm.js let L through, the textarea is still a typing target, so L stays put.
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    h.terms.at(-1)!.keyHandler = () => false;
    await user.keyboard("l");
    expect(await editorTabs()).toEqual(["zzweb01"]);
  });

  it("^⇧M maximizes the panel over the editor and restores it", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    const work = document.querySelector(".workspace-shell__work")!;
    expect(work).not.toHaveClass("workspace-shell__work--terminal-max");
    // From inside the pane too: like ^` and ^⇧`, ^⇧M passes the shell to reach Raven (RAV-134).
    await waitFor(() => expect(paneInput()).toHaveFocus());
    await user.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
    expect(work).toHaveClass("workspace-shell__work--terminal-max");
    expect(h.terms.at(-1)!.typed).toEqual([]);
    // A second ^⇧M from the pane restores it, and the pane keeps focus (RAV-134).
    await user.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
    expect(work).not.toHaveClass("workspace-shell__work--terminal-max");
    expect(panel()).not.toHaveAttribute("data-maximized", "true");
    expect(paneInput()).toHaveFocus();
    expect(h.terms.at(-1)!.typed).toEqual([]);
    // Maximized again, the button restores it too.
    await user.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
    expect(work).toHaveClass("workspace-shell__work--terminal-max");
    expect(panel()).toHaveAttribute("data-maximized", "true");
    // Maximized, there is no edge to drag.
    expect(within(panel()!).queryByRole("separator")).toBeNull();
    await user.click(within(panel()!).getByRole("button", { name: "Restore terminal" }));
    expect(work).not.toHaveClass("workspace-shell__work--terminal-max");
    expect(within(panel()!).getByRole("button", { name: "Maximize terminal" })).toBeInTheDocument();
  });

  it("its top edge resizes it between 200 and 520, and the height is remembered", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    const edge = within(panel()!).getByRole("separator", { name: "Resize terminal" });
    expect(edge).toHaveAttribute("aria-valuenow", "360");
    act(() => edge.focus());
    await user.keyboard("{ArrowUp}");
    expect(edge).toHaveAttribute("aria-valuenow", "376");
    await user.keyboard("{End}");
    expect(edge).toHaveAttribute("aria-valuenow", "520");
    await user.keyboard("{ArrowUp}");
    expect(edge).toHaveAttribute("aria-valuenow", "520");
    await user.keyboard("{Home}{ArrowDown}");
    expect(edge).toHaveAttribute("aria-valuenow", "200");
    expect(localStorage.getItem(PANEL_HEIGHT_KEY)).toBe("200");
  });

  it("Screenshot saves the focused pane as a screenshot entry on the Target host, and toasts it", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await user.click(within(panel()!).getByRole("button", { name: "Screenshot pane" }));
    await waitFor(() => expect(m.logCreate).toHaveBeenCalledTimes(1));
    const [engagementId, input] = m.logCreate.mock.calls[0]!;
    expect(engagementId).toBe("e1");
    expect(input).toMatchObject({
      title: "Screenshot",
      hostIds: ["h1"],
      content: { kind: "screenshot", caption: "", fileName: "198.51.100.21_info_shot.png" },
      attachment: { mime: "image/png" },
    });
    expect(shots.screens[0]!.closest("#terminal-main-pane")).not.toBeNull();
    await waitFor(() => expect(document.querySelector(".notice-toast")).toHaveTextContent("Screenshot saved to zzweb01"));
  });

  it("⌘⇧S with no Target saves the entry on the engagement with no host, and its toast says so (design §2.3)", async () => {
    const user = userEvent.setup();
    await mount("/e/e1");
    await user.keyboard(toggleKey);
    await terminals();
    expect(useTargetStore.getState().byEngagement.e1 ?? null).toBeNull();
    await waitFor(() => expect(paneInput()).toHaveFocus());
    await user.keyboard("{Meta>}{Shift>}s{/Shift}{/Meta}");
    await waitFor(() => expect(m.logCreate).toHaveBeenCalledTimes(1));
    expect(m.logCreate.mock.calls[0]![1]).toMatchObject({ hostIds: [], content: { kind: "screenshot" } });
    await waitFor(() => expect(document.querySelector(".notice-toast")).toHaveTextContent("Screenshot saved to the engagement log"));
  });

  it("Screenshot takes the split pane while it has focus", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await user.click(within(panel()!).getByRole("button", { name: "Split pane" }));
    await user.click(screen.getByRole("menuitem", { name: "New terminal" }));
    const split = await screen.findByRole("region", { name: /^Split pane/ });
    await waitFor(() => expect(split.querySelector("textarea")).toHaveFocus());
    await user.keyboard("{Meta>}{Shift>}s{/Shift}{/Meta}");
    await waitFor(() => expect(m.logCreate).toHaveBeenCalledTimes(1));
    expect(split.contains(shots.screens[0]!)).toBe(true);
  });

  it("⌘⇧S screenshots from the pane and from the page; with the panel hidden it does nothing", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await waitFor(() => expect(paneInput()).toHaveFocus());
    await user.keyboard("{Meta>}{Shift>}s{/Shift}{/Meta}");
    await waitFor(() => expect(m.logCreate).toHaveBeenCalledTimes(1));
    // The shell never sees it.
    expect(h.terms[0]!.typed).toEqual([]);
    act(() => screen.getByRole("button", { name: "Search commands, cards, this engagement, the Manual" }).focus());
    await user.keyboard("{Meta>}{Shift>}s{/Shift}{/Meta}");
    await waitFor(() => expect(m.logCreate).toHaveBeenCalledTimes(2));
    act(() => useTerminalPanelStore.getState().hide());
    await user.keyboard("{Meta>}{Shift>}s{/Shift}{/Meta}");
    await act(async () => {});
    expect(m.logCreate).toHaveBeenCalledTimes(2);
  });

  it("a held ⌘⇧S takes one shot; two quick presses take two, each with its own file name", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await waitFor(() => expect(paneInput()).toHaveFocus());
    await user.keyboard("{Meta>}{Shift>}{s>4/}{/Shift}{/Meta}");
    await waitFor(() => expect(m.logCreate).toHaveBeenCalledTimes(1));
    await user.keyboard("{Meta>}{Shift>}s{/Shift}{/Meta}{Meta>}{Shift>}s{/Shift}{/Meta}");
    await waitFor(() => expect(m.logCreate).toHaveBeenCalledTimes(3));
    expect(m.logCreate.mock.calls.map(([, input]) => (input.content as { fileName: string }).fileName)).toEqual([
      "198.51.100.21_info_shot.png",
      "198.51.100.21_info_shot_2.png",
      "198.51.100.21_info_shot_3.png",
    ]);
  });

  it("a screenshot that isn't saved says why, above the Bell", async () => {
    const user = userEvent.setup();
    m.logCreate.mockRejectedValue(new RavenError("io", "disk full"));
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await user.click(within(panel()!).getByRole("button", { name: "Screenshot pane" }));
    await waitFor(() => expect(document.querySelector(".notice-toast")).toHaveTextContent("Couldn't save the screenshot: disk full"));
    expect(document.querySelector(".notice-toast__icon")).toHaveClass("notice-toast__icon--warn");
    expect(within(document.querySelector<HTMLElement>(".notice-toast")!).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Dismiss"]);
  });

  it("⌘⇧S from the report editor's document never screenshots (RAV-147)", async () => {
    await mount("/e/e1/h/h1");
    act(() => useTerminalPanelStore.getState().show());
    await terminals();
    const editor = document.createElement("div");
    editor.dataset.reportEditor = "";
    editor.tabIndex = 0;
    document.body.append(editor);
    fireEvent.keyDown(editor, { key: "S", code: "KeyS", metaKey: true, shiftKey: true });
    await act(async () => {});
    expect(m.logCreate).not.toHaveBeenCalled();
    editor.remove();
  });

  it("a session that can't open says so in the panel", async () => {
    const user = userEvent.setup();
    m.terminalSpawn.mockRejectedValue(new RavenError("io", "no shell"));
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    expect(await within(panel()!).findByRole("alert")).toHaveTextContent("Couldn't open a terminal: no shell");
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);
  });
});

describe("changing Target selects that host's terminal tab (terminal spec §5.1, RAV-138)", () => {
  const mismatch = () => within(panel()!).queryByText(/^Pinned to /);
  /** The notice once it shows: its names are their own elements, so it is found by its opening words. */
  const notice = () => within(panel()!).findByText(/^Pinned to /);
  const newFor = (name: string) => within(panel()!).queryByRole("button", { name: `New terminal for ${name}` });

  /** Shows the panel with a session on zzweb01 (t1) and one on zzdb02 (t2), zzdb02's selected, Target zzdb02. */
  async function twoHosts(user: ReturnType<typeof userEvent.setup>) {
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await go("/e/e1/h/h2");
    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]));
  }

  it("selects the new Target's tab, from the Explorer and the Target picker, and focus stays where Target changed", async () => {
    const user = userEvent.setup();
    await twoHosts(user);
    const explorerHost = await screen.findByRole("treeitem", { name: /^zzweb01/ });
    await user.click(explorerHost.querySelector<HTMLElement>(".explorer__row")!);
    expect(useTargetStore.getState().byEngagement.e1).toBe("h1");
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    expect(explorerHost).toHaveFocus();
    expect(mismatch()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Target: zzweb01" }));
    await user.click(within(screen.getByRole("listbox", { name: "Hosts" })).getByRole("option", { name: /zzdb02/ }));
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]);
    expect(panel()!.contains(document.activeElement)).toBe(false);
    expect(paneInput()).not.toHaveFocus();
    expect(m.terminalSpawn).toHaveBeenCalledTimes(2);
  });

  it("of several tabs on the new Target, selects the one used most recently", async () => {
    const user = userEvent.setup();
    await twoHosts(user);
    // A second session on zzdb02 (t3), then the first one (t2) used again: t2 is the most recent.
    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "zzdb02", "[zzdb02]"]));
    await user.click(within(await terminals()).getAllByRole("tab", { name: "zzdb02" })[0]!);
    await user.click(within(await terminals()).getByRole("tab", { name: "zzweb01" }));
    await go("/e/e1/h/h1");
    await go("/e/e1/h/h2");
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]", "zzdb02"]);
  });

  it("with no session on the new Target, keeps the tab, says so in amber, opens none, and its action opens one", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await go("/e/e1/h/h2");
    expect(await termTabs()).toEqual(["[zzweb01]"]);
    expect(await notice()).toHaveTextContent("Pinned to zzweb01 · Target is zzdb02");
    expect(await notice()).toHaveClass("mismatch-notice__text");
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);

    await user.click(newFor("zzdb02")!);
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]));
    expect(m.terminalSpawn.mock.calls.at(-1)!.slice(0, 2)).toEqual(["e1", "h2"]);
    expect(mismatch()).toBeNull();
    expect(newFor("zzdb02")).toBeNull();
  });

  it("selecting a tab never changes Target; the notice shows while the selected tab's host isn't Target", async () => {
    const user = userEvent.setup();
    await twoHosts(user);
    await user.click(within(await terminals()).getByRole("tab", { name: "zzweb01" }));
    expect(useTargetStore.getState().byEngagement.e1).toBe("h2");
    expect(screen.getByRole("button", { name: "Target: zzdb02" })).toBeInTheDocument();
    expect(await notice()).toHaveTextContent("Pinned to zzweb01 · Target is zzdb02");
    expect(newFor("zzdb02")).toBeInTheDocument();
  });

  it("names a long-named host by its short name in the tab and the notice, the full name on hover", async () => {
    const user = userEvent.setup();
    m.hostsList.mockImplementation(async (id) => (id === "e1" ? [WEB, DB, LONG] : []));
    await mount("/e/e1/h/h3");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual([`[${LONG_SHORT}]`]));
    expect(within(await terminals()).getByRole("tab", { name: LONG_SHORT })).toHaveAttribute("title", LONG.name);

    await go("/e/e1/h/h2");
    expect(await notice()).toHaveTextContent(`Pinned to ${LONG_SHORT} · Target is zzdb02`);
    expect(within(await notice()).getByText(LONG_SHORT)).toHaveAttribute("title", LONG.name);

    await user.click(newFor("zzdb02")!);
    await waitFor(async () => expect(await termTabs()).toEqual([LONG_SHORT, "[zzdb02]"]));
    await go("/e/e1/h/h1");
    await user.click(newFor("zzweb01")!);
    await waitFor(async () => expect(await termTabs()).toEqual([LONG_SHORT, "zzdb02", "[zzweb01]"]));
    await go("/e/e1/h/h3");
    // The session on h3 is selected again: no notice. Selecting zzweb01's tab shows Target by its short name.
    await waitFor(async () => expect(await termTabs()).toEqual([`[${LONG_SHORT}]`, "zzdb02", "zzweb01"]));
    await user.click(within(await terminals()).getByRole("tab", { name: "zzweb01" }));
    await waitFor(async () => expect(await notice()).toHaveTextContent(`Pinned to zzweb01 · Target is ${LONG_SHORT}`));
    expect(within(await notice()).getByText(LONG_SHORT)).toHaveAttribute("title", LONG.name);
    expect(within(await notice()).getByText("zzweb01")).toHaveAttribute("title", "zzweb01");
    expect(newFor(LONG_SHORT)).toBeInTheDocument();
  });

  it("a session pinned to the engagement alone is never switched away from and never shows the notice", async () => {
    const user = userEvent.setup();
    // No host in view yet, so no Target: the first session is the engagement's alone.
    await mount("/e/e1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zsh]"]));
    await go("/e/e1/h/h1");
    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zsh", "[zzweb01]"]));
    await user.click(within(await terminals()).getByRole("tab", { name: "zsh" }));

    await go("/e/e1/h/h2");
    await go("/e/e1/h/h1");
    expect(await termTabs()).toEqual(["[zsh]", "zzweb01"]);
    expect(mismatch()).toBeNull();
    expect(within(panel()!).queryByRole("button", { name: /^New terminal for/ })).toBeNull();
  });

  it("when Target's session is the split pane's, the split pane becomes active in place; nothing swaps", async () => {
    const user = userEvent.setup();
    await twoHosts(user);
    // zzweb01 (t1) in the main pane, zzdb02 (t2) in the split pane; then the main pane made active, Target zzweb01.
    await go("/e/e1/h/h1");
    await user.click(within(panel()!).getByRole("button", { name: "Split pane" }));
    await user.click(screen.getByRole("menuitem", { name: "zzdb02" }));
    await waitFor(() => expect(focusedSession("e1")).toBe("t2"));
    await user.click(within(await terminals()).getByRole("tab", { name: "zzweb01" }));
    expect(focusedSession("e1")).toBe("t1");
    const explorerHost = screen.getByRole("treeitem", { name: /^zzdb02/ });

    await user.click(explorerHost.querySelector<HTMLElement>(".explorer__row")!);
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]);
    expect(screen.getByRole("tabpanel", { name: "zzweb01" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Split pane: zzdb02" })).toBeInTheDocument();
    // ^` and Send to terminal act on Target's session, where it already is; focus stays where Target changed.
    expect(focusedSession("e1")).toBe("t2");
    expect(explorerHost).toHaveFocus();

    // Back to zzweb01: the main pane is active again, still in place.
    await go("/e/e1/h/h1");
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    expect(screen.getByRole("region", { name: "Split pane: zzdb02" })).toBeInTheDocument();
    expect(focusedSession("e1")).toBe("t1");
  });

  it("follows Target while the panel is hidden, so it shows the new Target's tab", async () => {
    const user = userEvent.setup();
    await twoHosts(user);
    await user.click(within(panel()!).getByRole("button", { name: "Hide terminal" }));
    await go("/e/e1/h/h1");
    await user.click(screen.getByRole("button", { name: "Terminals" }));
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
  });
});

describe("the mismatch notice follows the active pane (RAV-195)", () => {
  const notices = () => within(panel()!).queryAllByText(/^Pinned to /);
  const mainPane = () => document.getElementById("terminal-main-pane")!;
  const splitPane = () => screen.getByRole("region", { name: /^Split pane: / });
  const tab = async (name: string) => within(await terminals()).getByRole("tab", { name });

  /**
   * zzweb01 (t1) in the main pane and zzdb02 (t2) in the split pane, the split pane active, Target zzweb01: the session
   * on zzweb01 is opened first, then zzdb02's from its page, then zzweb01 made Target again and zzdb02 split off.
   */
  async function sideBySide(user: ReturnType<typeof userEvent.setup>) {
    m.hostsList.mockImplementation(async (id) => (id === "e1" ? [WEB, DB, LONG] : []));
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await go("/e/e1/h/h2");
    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]));
    await go("/e/e1/h/h1");
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]));
    await user.click(within(panel()!).getByRole("button", { name: "Split pane" }));
    await user.click(screen.getByRole("menuitem", { name: "zzdb02" }));
    await waitFor(() => expect(focusedSession("e1")).toBe("t2"));
  }

  it("split pane active and off Target: under the split pane alone, naming its session", async () => {
    const user = userEvent.setup();
    await sideBySide(user);
    expect(notices()).toHaveLength(1);
    expect(within(splitPane()).getByText(/^Pinned to /)).toHaveTextContent("Pinned to zzdb02 · Target is zzweb01");
    expect(within(splitPane()).getByRole("button", { name: "New terminal for zzweb01" })).toBeInTheDocument();
    expect(within(mainPane()).queryByText(/^Pinned to /)).toBeNull();
  });

  it("split pane active and on Target: no notice anywhere, though the main pane's session is on another host", async () => {
    const user = userEvent.setup();
    await sideBySide(user);
    await go("/e/e1/h/h2");
    expect(useTargetStore.getState().byEngagement.e1).toBe("h2");
    expect(focusedSession("e1")).toBe("t2");
    expect(notices()).toEqual([]);
    expect(within(panel()!).queryByRole("button", { name: /^New terminal for/ })).toBeNull();
  });

  it("main pane active and off Target: under the main pane alone; the split pane, on Target, shows none", async () => {
    const user = userEvent.setup();
    await sideBySide(user);
    await go("/e/e1/h/h2");
    await user.click(await tab("zzweb01"));
    expect(focusedSession("e1")).toBe("t1");
    expect(notices()).toHaveLength(1);
    expect(within(mainPane()).getByText(/^Pinned to /)).toHaveTextContent("Pinned to zzweb01 · Target is zzdb02");
    expect(within(splitPane()).queryByText(/^Pinned to /)).toBeNull();
  });

  it("moves with the active pane, by tab and by a click in a pane, when neither is on Target", async () => {
    const user = userEvent.setup();
    await sideBySide(user);
    // Target the long-named host, which has no session: the split pane stays active, and the notice with it.
    await go("/e/e1/h/h3");
    expect(focusedSession("e1")).toBe("t2");
    expect(within(splitPane()).getByText(/^Pinned to /)).toHaveTextContent(`Pinned to zzdb02 · Target is ${LONG_SHORT}`);
    expect(within(mainPane()).queryByText(/^Pinned to /)).toBeNull();

    await user.click(await tab("zzweb01"));
    expect(within(mainPane()).getByText(/^Pinned to /)).toHaveTextContent(`Pinned to zzweb01 · Target is ${LONG_SHORT}`);
    expect(within(splitPane()).queryByText(/^Pinned to /)).toBeNull();

    // Focus arriving in the split pane makes it active again.
    act(() => splitPane().querySelector<HTMLTextAreaElement>("textarea.xterm-helper-textarea")!.focus());
    await waitFor(() => expect(focusedSession("e1")).toBe("t2"));
    expect(within(splitPane()).getByText(/^Pinned to /)).toHaveTextContent(`Pinned to zzdb02 · Target is ${LONG_SHORT}`);
    expect(notices()).toHaveLength(1);
  });

  it("closing the split pane leaves the main pane active, and the notice goes back under it", async () => {
    const user = userEvent.setup();
    await sideBySide(user);
    await go("/e/e1/h/h3");
    await user.click(within(splitPane()).getByRole("button", { name: "Close pane" }));
    expect(screen.queryByRole("region", { name: /^Split pane: / })).toBeNull();
    expect(within(mainPane()).getByText(/^Pinned to /)).toHaveTextContent(`Pinned to zzweb01 · Target is ${LONG_SHORT}`);
    expect(notices()).toHaveLength(1);
  });
});

describe("deleting the Target host moves Target to the one before it, and the terminal follows (owner decision, RAV-98)", () => {
  const termIn = (pane: Element | null) => h.terms.find((t) => t.textarea && pane?.contains(t.textarea));
  const mainPane = () => document.getElementById("terminal-main-pane");
  const explorerSelected = () =>
    within(screen.getByRole("complementary", { name: "Explorer" }))
      .queryAllByRole("treeitem", { selected: true })
      .map((b) => b.getAttribute("aria-label"));
  const notice = () => within(panel()!).queryByText(/^Pinned to /);

  /** Hosts as the vault holds them: a delete takes one out. */
  let hosts: Host[] = [];
  beforeEach(() => {
    hosts = [WEB, DB];
    m.hostsList.mockImplementation(async (id) => (id === "e1" ? hosts : []));
    m.hostDelete.mockImplementation(async (id) => {
      hosts = hosts.filter((x) => x.id !== id);
      return null;
    });
  });

  /** Deletes the host whose page is in view, from its header's Edit host dialog, as the owner does. */
  async function deleteInView(user: ReturnType<typeof userEvent.setup>, name: string) {
    const header = within(await screen.findByRole("region", { name: "Host" }));
    await user.click(header.getByRole("button", { name: "Edit host" }));
    await user.click(await screen.findByRole("button", { name: "Delete host" }));
    const confirm = await screen.findByRole("dialog", { name: `Delete ${name}?` });
    await user.click(within(confirm).getByRole("button", { name: "Delete host" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  /** Types what Send to terminal types (useSendToTerminal), with the Target it reads. */
  const send = (text: string) =>
    act(() => useTerminalPanelStore.getState().sendToTerminal("e1", useTargetStore.getState().byEngagement.e1 ?? null, text));

  it("with a session on the host before it: Target and the terminal tab move there, and focus stays out of the panel", async () => {
    const user = userEvent.setup();
    // zzweb01 (t1), then zzdb02 (t2), zzdb02's tab selected: Target zzdb02, zzweb01 the one before it.
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await go("/e/e1/h/h2");
    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]));

    await deleteInView(user, "zzdb02");
    expect(useTargetStore.getState().byEngagement.e1).toBe("h1");
    expect(await screen.findByRole("button", { name: "Target: zzweb01" })).toBeInTheDocument();
    // The Board is in view, so the Explorer selects its row, the engagement's (design §1.4), not Target's.
    await waitFor(() => expect(explorerSelected()).toEqual(["Lab Zz"]));
    // zzdb02's shell runs on in its tab; zzweb01's tab is selected, as a Target change from the Explorer selects it.
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    expect(focusedSession("e1")).toBe("t1");
    expect(notice()).toBeNull();
    // No keystroke reaches a shell: focus isn't in the panel.
    expect(panel()!.contains(document.activeElement)).toBe(false);
    expect(paneInput()).not.toHaveFocus();

    // Send to terminal goes to the tab shown selected: zzweb01's, Target's.
    await send("id");
    await waitFor(() => expect(termIn(mainPane())?.pasted).toEqual(["id"]));
    expect(within(await terminals()).getByRole("tab", { selected: true })).toHaveTextContent("zzweb01");
    expect(m.terminalSpawn).toHaveBeenCalledTimes(2);
  });

  it("with no session on the host before it: the deleted host's tab stays selected, and the notice names the new Target", async () => {
    const user = userEvent.setup();
    // zzweb01 picked first with no session open; zzdb02's page opens the panel, its session (t1) the only one.
    await mount("/e/e1/h/h1");
    await go("/e/e1/h/h2");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzdb02]"]));

    await deleteInView(user, "zzdb02");
    expect(useTargetStore.getState().byEngagement.e1).toBe("h1");
    await waitFor(() => expect(explorerSelected()).toEqual(["Lab Zz"]));
    expect(await termTabs()).toEqual(["[zzdb02]"]);
    expect(await within(panel()!).findByText(/^Pinned to /)).toHaveTextContent("Pinned to zzdb02 · Target is zzweb01");
    expect(paneInput()).not.toHaveFocus();

    // Send to terminal goes to the tab shown selected, as after any Target change with no session on it (RAV-138).
    await send("id");
    await waitFor(() => expect(termIn(mainPane())?.pasted).toEqual(["id"]));
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);
  });

  it("with no host before it: Target goes blank and the panel stays as it was", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h2");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzdb02]"]));

    await deleteInView(user, "zzdb02");
    expect(useTargetStore.getState().byEngagement.e1).toBeUndefined();
    expect(await screen.findByRole("button", { name: "Target" })).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole("complementary", { name: "Explorer" })).getByRole("treeitem", { name: /^zzweb01/ })).toBeInTheDocument());
    await waitFor(() => expect(explorerSelected()).toEqual(["Lab Zz"]));
    expect(await termTabs()).toEqual(["[zzdb02]"]);
    expect(notice()).toBeNull();
    expect(paneInput()).not.toHaveFocus();

    await send("id");
    await waitFor(() => expect(termIn(mainPane())?.pasted).toEqual(["id"]));
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);
  });

  it("with no Target and no session left, Send to terminal opens one pinned to the engagement alone, not the deleted host", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h2");
    await deleteInView(user, "zzdb02");
    expect(useTargetStore.getState().byEngagement.e1).toBeUndefined();

    await send("id");
    await waitFor(async () => expect(await termTabs()).toEqual(["[zsh]"]));
    expect(m.terminalSpawn.mock.calls[0]!.slice(0, 2)).toEqual(["e1", null]);
    await waitFor(() => expect(termIn(mainPane())?.pasted).toEqual(["id"]));
  });
});

describe("split pane (FR-15, design spec §2.3, RAV-87)", () => {
  const split = () => screen.queryByRole("region", { name: /^Split pane/ });
  const splitInput = () => split()?.querySelector<HTMLTextAreaElement>("textarea.xterm-helper-textarea") ?? null;
  const closeKey = "{Meta>}{Shift>}w{/Shift}{/Meta}";
  const menuItems = () => within(screen.getByRole("menu", { name: "Show in split pane" })).getAllByRole("menuitem").map((i) => i.textContent);

  /** Shows the panel on zzweb01 with a second session on zzdb02, zzweb01's tab selected. */
  async function twoSessions(user: ReturnType<typeof userEvent.setup>) {
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await go("/e/e1/h/h2");
    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]));
    await user.click(within(await terminals()).getByRole("tab", { name: "zzweb01" }));
  }

  beforeEach(() => setOs("mac"));

  it("Split pane offers New terminal: a session pinned to the Target, its own tab, beside the main pane's, focused", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    expect(split()).toBeNull();

    await user.click(within(panel()!).getByRole("button", { name: "Split pane" }));
    // The main pane's own session isn't offered: a pane never mirrors another.
    expect(menuItems()).toEqual(["New terminal"]);
    await user.click(screen.getByRole("menuitem", { name: "New terminal" }));

    await waitFor(() => expect(split()).not.toBeNull());
    expect(m.terminalSpawn.mock.calls.at(-1)!.slice(0, 2)).toEqual(["e1", "h1"]);
    // The main pane keeps its session; the new one has a tab of its own, selected while the split pane is active.
    expect(await termTabs()).toEqual(["zzweb01", "[zzweb01]"]);
    expect(screen.getByRole("tabpanel", { name: "zzweb01" })).toBeInTheDocument();
    expect(within(split()!).getByText("zzweb01")).toBeInTheDocument();
    await waitFor(() => expect(splitInput()).toHaveFocus());
    expect(focusedSession("e1")).toBe("t2");
    expect(m.terminalAttach.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(["t1", "t2"]));
  });

  it("picks an open session other than the main pane's, and the split pane's own is marked", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    await user.click(within(panel()!).getByRole("button", { name: "Split pane" }));
    expect(menuItems()).toEqual(["zzdb02", "New terminal"]);
    await user.click(screen.getByRole("menuitem", { name: "zzdb02" }));
    expect(split()).toHaveAccessibleName("Split pane: zzdb02");
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]);
    await waitFor(() => expect(splitInput()).toHaveFocus());
    expect(m.terminalSpawn).toHaveBeenCalledTimes(2);

    await user.click(within(panel()!).getByRole("button", { name: "Split pane" }));
    expect(screen.getByRole("menuitem", { name: "zzdb02" })).toHaveAttribute("aria-current", "true");
    // The menu's keys: ↓ wraps, End and Home go to the ends.
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "zzdb02" })).toHaveFocus());
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: "New terminal" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "zzdb02" })).toHaveFocus();
    await user.keyboard("{End}{Home}");
    expect(screen.getByRole("menuitem", { name: "zzdb02" })).toHaveFocus();
    // Esc only closes the menu.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(split()).toHaveAccessibleName("Split pane: zzdb02");
  });

  it("draws the focus ring on the split pane only when it was picked by keyboard", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    const splitView = () => split()!.querySelector(".terminal-view");
    await user.click(within(panel()!).getByRole("button", { name: "Split pane" }));
    await user.click(screen.getByRole("menuitem", { name: "zzdb02" }));
    await waitFor(() => expect(splitInput()).toHaveFocus());
    expect(splitView()).not.toHaveAttribute("data-keyboard-focus");

    act(() => useTerminalPanelStore.getState().closeSplit("e1"));
    act(() => within(panel()!).getByRole("button", { name: "Split pane" }).focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "zzdb02" })).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(splitInput()).toHaveFocus());
    expect(splitView()).toHaveAttribute("data-keyboard-focus");
  });

  it("Close pane and ⌘⇧W close it, from inside it too; its session runs on in its tab and the main pane takes focus", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    await waitFor(() => expect(splitInput()).toHaveFocus());

    await user.keyboard(closeKey);
    expect(split()).toBeNull();
    expect(h.terms.flatMap((t) => t.typed)).toEqual([]);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    expect(focusedSession("e1")).toBe("t1");
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    expect(m.terminalClose).not.toHaveBeenCalled();

    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    await user.click(within(split()!).getByRole("button", { name: "Close pane" }));
    expect(split()).toBeNull();
    expect(m.terminalClose).not.toHaveBeenCalled();
  });

  it("selecting a tab never swaps the panes: a pane's own tab makes that pane active, in place (owner decision, RAV-138)", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    const tab = (name: string) => within(panel()!).getByRole("tab", { name });

    // The main pane's tab: the main pane is active; neither pane changes what it shows.
    await user.click(tab("zzweb01"));
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    expect(focusedSession("e1")).toBe("t1");
    expect(tab("zzweb01")).toHaveFocus();

    // The split pane's tab: the split pane is active, in place, and the tab marks it.
    await user.click(tab("zzdb02"));
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]);
    expect(screen.getByRole("tabpanel", { name: "zzweb01" })).toBeInTheDocument();
    expect(split()).toHaveAccessibleName("Split pane: zzdb02");
    expect(focusedSession("e1")).toBe("t2");
    expect(tab("zzdb02")).toHaveAttribute("aria-controls", "terminal-split-pane");
    // Focus stays on the tab; asked to focus the panel's pane (^` from the page), it goes to the split pane.
    expect(tab("zzdb02")).toHaveFocus();
    act(() => useTerminalPanelStore.getState().requestFocus());
    await waitFor(() => expect(splitInput()).toHaveFocus());

    // The arrows walk the tabs from the active one, still without moving a session.
    act(() => tab("zzdb02").focus());
    await user.keyboard("{ArrowLeft}");
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    expect(split()).toHaveAccessibleName("Split pane: zzdb02");
  });

  it("closing the split pane's tab closes it; closing the main pane's passes over the split pane's session", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    await act(() => useTerminalPanelStore.getState().open("e1", "h1"));
    // Tabs t1 (zzweb01), t2 (zzdb02), t3 (zzweb01); the main pane on t1, the split pane on t2.
    act(() => useTerminalPanelStore.getState().select("e1", "t1"));
    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    await user.click(within(panel()!).getAllByRole("button", { name: "Close zzweb01" })[0]!);
    // The main pane takes t3; the split pane stays the active one, so its tab stays selected.
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzdb02]", "zzweb01"]));
    expect(screen.getByRole("tabpanel", { name: "zzweb01" })).toBeInTheDocument();
    expect(split()).toHaveAccessibleName("Split pane: zzdb02");

    // The last session but the split pane's: it moves to the main pane, and the split pane closes.
    await user.click(within(panel()!).getByRole("button", { name: "Close zzweb01" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzdb02]"]));
    expect(split()).toBeNull();

    await user.click(within(panel()!).getByRole("button", { name: "New terminal" }));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzdb02", "[zzdb02]"]));
    act(() => useTerminalPanelStore.getState().select("e1", "t2"));
    await act(() => useTerminalPanelStore.getState().split("e1", "t4"));
    await user.click(within(panel()!).getAllByRole("button", { name: "Close zzdb02" })[1]!);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzdb02]"]));
    expect(split()).toBeNull();
  });

  it("both panes keep their sessions through hide and show, and ^` gives focus back to the pane that last had it", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    await waitFor(() => expect(splitInput()).toHaveFocus());
    await user.keyboard(toggleKey);
    expect(panel()).toBeNull();
    await user.keyboard(toggleKey);
    await waitFor(() => expect(splitInput()).toHaveFocus());
    expect(screen.getByRole("tabpanel", { name: "zzweb01" })).toBeInTheDocument();
    expect(split()).toHaveAccessibleName("Split pane: zzdb02");

    // Focus in the main pane makes it the focused one, and it stays so with focus outside the panel.
    act(() => paneInput()!.focus());
    act(() => (document.activeElement as HTMLElement).blur());
    expect(focusedSession("e1")).toBe("t1");
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    expect(m.terminalClose).not.toHaveBeenCalled();
  });

  it("its left edge resizes it, the main pane keeping 480, and the width is remembered", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    const body = document.querySelector<HTMLElement>(".terminal-panel__body")!;
    Object.defineProperty(body, "clientWidth", { configurable: true, value: 1000 });
    const edge = within(split()!).getByRole("separator", { name: "Resize split pane" });
    expect(edge).toHaveAttribute("aria-valuenow", "320");
    expect(edge).toHaveAttribute("aria-valuemin", "200");
    act(() => edge.focus());
    await user.keyboard("{ArrowLeft}");
    expect(edge).toHaveAttribute("aria-valuenow", "336");
    // The most it may take: the body's 1000 less the main pane's 480.
    expect(edge).toHaveAttribute("aria-valuemax", "520");
    await user.keyboard("{End}");
    expect(edge).toHaveAttribute("aria-valuenow", "520");
    await user.keyboard("{ArrowLeft}");
    expect(edge).toHaveAttribute("aria-valuenow", "520");
    await user.keyboard("{Home}{ArrowRight}");
    expect(edge).toHaveAttribute("aria-valuenow", "200");
    expect(localStorage.getItem(SPLIT_WIDTH_KEY)).toBe("200");
  });

  it("⌘⇧W with no split pane does nothing, and is Ctrl+Alt+W on Linux", async () => {
    const user = userEvent.setup();
    await twoSessions(user);
    // From inside the main pane: the chord is Raven's even with nothing to close, so the shell never gets it.
    act(() => paneInput()!.focus());
    await user.keyboard(closeKey);
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    expect(h.terms.flatMap((t) => t.typed)).toEqual([]);
    setOs("linux");
    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    expect(within(split()!).getByRole("button", { name: "Close pane" })).toBeInTheDocument();
    await waitFor(() => expect(splitInput()).toHaveFocus());
    await user.keyboard("{Control>}{Alt>}w{/Alt}{/Control}");
    expect(split()).toBeNull();
    expect(h.terms.flatMap((t) => t.typed)).toEqual([]);
  });
});

describe("the split pane comes back after a reload or a lock (owner decision, RAV-151)", () => {
  const split = () => screen.queryByRole("region", { name: /^Split pane/ });
  const state = (id = "e1") => useTerminalPanelStore.getState().byEngagement[id]!;
  const remembered = () => JSON.parse(localStorage.getItem(SPLIT_SESSIONS_KEY) ?? "{}") as Record<string, string>;
  /** A reload or a lock and unlock: the tabs are forgotten, then read again from Rust, whose sessions ran on. */
  async function relist(...ids: string[]) {
    act(() => useTerminalPanelStore.getState().reset());
    for (const id of ids.length ? ids : ["e1"]) await act(() => useTerminalPanelStore.getState().load(id));
  }
  /** Tabs t1 (zzweb01) and t2 (zzdb02) in e1, the main pane on t1 and the split pane on t2, the newest tab. */
  async function splitOpen() {
    const panel = useTerminalPanelStore.getState();
    await act(() => panel.open("e1", "h1"));
    await act(() => panel.split("e1", null, "h2"));
    expect(state()).toMatchObject({ selected: "t1", split: "t2" });
  }

  it("comes back on the same session, the main pane on its own, though the split pane's is the newest tab", async () => {
    await splitOpen();
    expect(remembered()).toEqual({ e1: "t2" });
    await relist();
    expect(state()).toMatchObject({ selected: "t1", split: "t2", focused: "main", error: null });
    // Only the session id is stored, where the split pane's width is.
    expect(localStorage.getItem(SPLIT_SESSIONS_KEY)).toBe('{"e1":"t2"}');
  });

  it("shows again in the panel after the lock, beside the main pane", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await act(() => useTerminalPanelStore.getState().split("e1", null, "h2"));
    await waitFor(() => expect(split()).toHaveAccessibleName("Split pane: zzdb02"));
    // The lock unmounts the workspace, and the unlock mounts it again, reading the sessions afresh.
    await relist();
    await waitFor(() => expect(split()).toHaveAccessibleName("Split pane: zzdb02"));
    expect(screen.getByRole("tabpanel", { name: "zzweb01" })).toBeInTheDocument();
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
  });

  it("never swaps on restore: selecting the split pane's session afterwards focuses it in place", async () => {
    await splitOpen();
    await relist();
    act(() => useTerminalPanelStore.getState().select("e1", "t2"));
    expect(state()).toMatchObject({ selected: "t1", split: "t2", focused: "split" });
    act(() => useTerminalPanelStore.getState().select("e1", "t1"));
    expect(state()).toMatchObject({ selected: "t1", split: "t2", focused: "main" });
  });

  it("a session that ended while locked: the main pane only, no error, and the entry is cleared", async () => {
    await splitOpen();
    act(() => useTerminalPanelStore.getState().reset());
    rust = rust.filter((s) => s.id !== "t2");
    await act(() => useTerminalPanelStore.getState().load("e1"));
    expect(state()).toMatchObject({ selected: "t1", split: null, focused: "main", error: null });
    expect(remembered()).toEqual({});
  });

  it("the main pane's session ended, leaving only the split pane's: it shows in the main pane and the split stays closed", async () => {
    await splitOpen();
    act(() => useTerminalPanelStore.getState().reset());
    rust = rust.filter((s) => s.id !== "t1");
    await act(() => useTerminalPanelStore.getState().load("e1"));
    expect(state()).toMatchObject({ selected: "t2", split: null, focused: "main" });
    expect(remembered()).toEqual({});
  });

  it("closing the split pane, or its session, clears the entry, so no split comes back", async () => {
    await splitOpen();
    act(() => useTerminalPanelStore.getState().closeSplit("e1"));
    expect(remembered()).toEqual({});
    await relist();
    // No split to pass over: the main pane takes the newest tab, as it always has.
    expect(state()).toMatchObject({ selected: "t2", split: null });

    act(() => useTerminalPanelStore.getState().select("e1", "t1"));
    await act(() => useTerminalPanelStore.getState().split("e1", "t2"));
    expect(remembered()).toEqual({ e1: "t2" });
    await act(() => useTerminalPanelStore.getState().close("e1", "t2"));
    expect(remembered()).toEqual({});
    await relist();
    expect(state()).toMatchObject({ selected: "t1", split: null });
    expect(rust.map((s) => s.id)).toEqual(["t1"]);
  });

  it("each engagement restores its own split", async () => {
    await splitOpen();
    const panel = useTerminalPanelStore.getState();
    await act(() => panel.open("e2", null));
    await act(() => panel.open("e2", null));
    await act(() => panel.select("e2", "t3"));
    await act(() => panel.split("e2", "t4"));
    expect(remembered()).toEqual({ e1: "t2", e2: "t4" });
    await relist("e1", "e2");
    expect(state("e1")).toMatchObject({ selected: "t1", split: "t2" });
    expect(state("e2")).toMatchObject({ selected: "t3", split: "t4" });

    act(() => useTerminalPanelStore.getState().closeSplit("e2"));
    await relist("e1", "e2");
    expect(state("e1")).toMatchObject({ split: "t2" });
    expect(state("e2")).toMatchObject({ split: null });
  });

  it("a listing that fails keeps the entry for the next one", async () => {
    await splitOpen();
    act(() => useTerminalPanelStore.getState().reset());
    m.terminalList.mockRejectedValueOnce(new RavenError("io", "list failed"));
    await act(() => useTerminalPanelStore.getState().load("e1"));
    expect(remembered()).toEqual({ e1: "t2" });
    await act(() => useTerminalPanelStore.getState().load("e1"));
    expect(state()).toMatchObject({ selected: "t1", split: "t2" });
  });
});

describe("key routing while a pane has focus (FR-18, design spec §3.2, RAV-88)", () => {
  /** Shows the panel from the editor tab by keyboard, and returns the pane's terminal once its pane has focus. */
  async function focusPane(user: ReturnType<typeof userEvent.setup>) {
    await mount("/e/e1/h/h1");
    await editorTabs();
    await user.keyboard(toggleKey);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    return h.terms.at(-1)!;
  }
  const shortcutsOpen = () => document.querySelector(".shortcuts-popover") !== null;

  it("letters, digits and ? are typed into the shell, and none of Raven's keys fires", async () => {
    const user = userEvent.setup();
    const term = await focusPane(user);
    await user.keyboard("aLn17?");
    expect(term.typed).toEqual(["a", "L", "n", "1", "7", "?"]);
    expect(paneInput()).toHaveFocus();
    expect(await editorTabs()).toEqual(["zzweb01"]);
    expect(shortcutsOpen()).toBe(false);
    expect(screen.queryByRole("region", { name: "New log entry" })).toBeNull();
  });

  it("the xterm.js textarea counts as typing, so the letter keys and ? stay put even if a key got past xterm.js", async () => {
    const user = userEvent.setup();
    const term = await focusPane(user);
    term.keyHandler = () => false;
    await user.keyboard("l?");
    expect(await editorTabs()).toEqual(["zzweb01"]);
    expect(shortcutsOpen()).toBe(false);
  });

  it("Esc never blurs the pane or leaves the page, even if it got past xterm.js", async () => {
    const user = userEvent.setup();
    const term = await focusPane(user);
    await user.keyboard("{Escape}");
    expect(term.typed).toEqual(["Escape"]);
    // useEscapeTo is a window listener: let the next Esc reach it.
    term.keyHandler = () => false;
    await user.keyboard("{Escape}");
    expect(paneInput()).toHaveFocus();
    expect(await editorTabs()).toEqual(["zzweb01"]);
    expect(within(screen.getByRole("tablist", { name: "Open editors" })).getByRole("tab", { name: "zzweb01" })).toHaveAttribute("aria-selected", "true");
  });

  it("on macOS, ^C, ^R, ^W and ^L go to the shell; ⌘K, ⌘W and ⌘L reach Raven", async () => {
    const user = userEvent.setup();
    const term = await focusPane(user);
    await user.keyboard("{Control>}crwl{/Control}");
    expect(term.typed).toEqual(["c", "r", "w", "l"]);
    await user.keyboard("{Meta>}k{/Meta}");
    expect(usePaletteStore.getState().isOpen).toBe(true);
    act(() => usePaletteStore.getState().close());
    act(() => paneInput()!.focus());
    await user.keyboard("{Meta>}w{/Meta}");
    await waitFor(() => expect(within(screen.getByRole("tablist", { name: "Open editors" })).queryByRole("tab", { name: "zzweb01" })).toBeNull());
    expect(term.typed).toEqual(["c", "r", "w", "l"]);
  });

  it("on Linux, plain Ctrl is the shell's: Ctrl+K, Ctrl+W and Ctrl+L type; Ctrl+Shift+K and Ctrl+Shift+W reach Raven", async () => {
    setOs("linux");
    const user = userEvent.setup();
    const term = await focusPane(user);
    // Each is a Raven key outside a pane (Ctrl+K search, Ctrl+W close tab, Ctrl+L lock): in a pane, none fires.
    await user.keyboard("{Control>}kwlr{/Control}");
    expect(term.typed).toEqual(["k", "w", "l", "r"]);
    expect(usePaletteStore.getState().isOpen).toBe(false);
    expect(m.vaultLock).not.toHaveBeenCalled();
    expect(await editorTabs()).toEqual(["zzweb01"]);
    await user.keyboard("{Control>}{Shift>}K{/Shift}{/Control}");
    expect(usePaletteStore.getState().isOpen).toBe(true);
    act(() => usePaletteStore.getState().close());
    act(() => paneInput()!.focus());
    await user.keyboard("{Control>}{Shift>}W{/Shift}{/Control}");
    await waitFor(() => expect(within(screen.getByRole("tablist", { name: "Open editors" })).queryByRole("tab", { name: "zzweb01" })).toBeNull());
    expect(term.typed).toEqual(["k", "w", "l", "r"]);
  });

  it("^⇧M maximizes and restores, and ^` hides, from the pane on Linux too", async () => {
    setOs("linux");
    const user = userEvent.setup();
    const term = await focusPane(user);
    await user.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
    expect(panel()).toHaveAttribute("data-maximized", "true");
    await user.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
    expect(panel()).not.toHaveAttribute("data-maximized", "true");
    expect(paneInput()).toHaveFocus();
    await user.keyboard(toggleKey);
    expect(panel()).toBeNull();
    expect(term.typed).toEqual([]);
  });

  it("draws the focus ring when focus arrives by keyboard, not by a click", async () => {
    const user = userEvent.setup();
    await focusPane(user);
    const view = () => panel()!.querySelector(".terminal-view")!;
    expect(view()).toHaveAttribute("data-keyboard-focus");
    await user.click(paneInput()!);
    expect(view()).not.toHaveAttribute("data-keyboard-focus");
    act(() => paneInput()!.blur());
    await user.click(paneInput()!);
    expect(paneInput()).toHaveFocus();
    expect(view()).not.toHaveAttribute("data-keyboard-focus");
  });
});

describe("Clear history on lock (RAV-83, RAV-260)", () => {
  it("is no longer in the header: Settings › Security is its only home", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    expect(within(panel()!).queryByRole("button", { name: /Clear history on lock/ })).toBeNull();
    expect(within(panel()!).queryByRole("switch")).toBeNull();
  });
});

describe("Session Capture (design spec §2.3, RAV-130, RAV-218)", () => {
  const capture = () => within(panel()!).getByRole("button", { name: "Session Capture" });
  const pressed = (on: boolean) => waitFor(() => expect(capture()).toHaveAttribute("aria-pressed", String(on)));
  const captureKey = "{Meta>}{Shift>}c{/Shift}{/Meta}";

  it("shows the engagement's own setting, and each engagement's when switching", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await pressed(true);
    expect(capture()).toBeEnabled();
    await go("/e/e2");
    await pressed(false);
    await go("/e/e1/h/h1");
    await pressed(true);
  });

  it("a click turns Capture off and on for the engagement", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await pressed(true);
    await user.click(capture());
    await pressed(false);
    expect(m.engagementSetCapture).toHaveBeenLastCalledWith("e1", false);
    await user.click(capture());
    await pressed(true);
    expect(m.engagementSetCapture).toHaveBeenLastCalledWith("e1", true);
    expect(captureOn).toEqual({ e1: true, e2: false });
  });

  it("two quick presses each count: the second turns back what the first asked for, in order", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await pressed(true);
    // The vault is slow: the first call is still out when the second press comes.
    const releases: (() => void)[] = [];
    m.engagementSetCapture.mockImplementation(
      (id, on) =>
        new Promise((resolve) =>
          releases.push(() => {
            captureOn[id] = on;
            resolve({ ...E1, captureOn: on });
          }),
        ),
    );
    await user.keyboard(captureKey);
    expect(capture()).toHaveAttribute("aria-pressed", "false");
    await user.click(capture());
    expect(capture()).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(releases).toHaveLength(1));
    act(() => releases[0]!());
    await waitFor(() => expect(releases).toHaveLength(2));
    act(() => releases[1]!());
    await pressed(true);
    expect(m.engagementSetCapture.mock.calls).toEqual([["e1", false], ["e1", true]]);
    expect(captureOn.e1).toBe(true);
  });

  it("a failed call shows the stored setting again", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await pressed(true);
    m.engagementSetCapture.mockRejectedValueOnce(new RavenError("io", "disk full"));
    await user.click(capture());
    await pressed(true);
    expect(captureOn.e1).toBe(true);
  });

  it("⌘⇧C turns it off and on, from the page and from inside the pane, where it doesn't reach the shell", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await pressed(true);
    await waitFor(() => expect(document.activeElement).toBe(paneInput()));
    await user.keyboard(captureKey);
    await pressed(false);
    expect(captureOn.e1).toBe(false);
    expect(h.terms.at(-1)!.typed).toEqual([]);
    (document.activeElement as HTMLElement).blur();
    await user.keyboard(captureKey);
    await pressed(true);
    expect(captureOn.e1).toBe(true);
  });

  it("is small, led by a circle that fills while on, with ⌘⇧C in its tooltip and not on the button", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    await pressed(true);
    expect(capture()).toHaveClass("toggle", "toggle--sm");
    expect(capture().querySelector(".kbd")).toBeNull();
    expect(capture()).toHaveTextContent(/^Session Capture$/);
    const glyph = () => capture().querySelector("svg")!.innerHTML;
    const filled = glyph();
    await user.click(capture());
    await pressed(false);
    expect(glyph()).not.toBe(filled);
    act(() => capture().blur());
    act(() => capture().focus());
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("Session Capture");
    expect(tip).toHaveTextContent("⌘⇧C");
  });

  it("leads the header's actions, which are exactly Session Capture, Screenshot, Split pane, Minimize, Maximize and Hide", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await terminals();
    const actions = panel()!.querySelector(".terminal-panel__actions")!;
    const names = within(actions as HTMLElement)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names).toEqual([
      "Session Capture",
      "Screenshot pane",
      "Split pane",
      "Minimize terminal",
      "Maximize terminal",
      "Hide terminal",
    ]);
  });
});

describe("Send to terminal from command blocks (FR-14, design spec §2.2, RAV-89)", () => {
  /** The host page's first command block: its command as shown, and its Send to terminal button. */
  async function firstBlock() {
    const send = (await screen.findAllByRole("button", { name: /^Send to terminal: / }))[0]!;
    const text = send.closest(".command-block__box")!.querySelector("code")!.textContent!;
    return { send, text };
  }
  /** The fake xterm.js drawing the terminal in `pane`. */
  const termIn = (pane: Element | null) => h.terms.find((t) => t.textarea && pane?.contains(t.textarea));
  const mainPane = () => document.getElementById("terminal-main-pane");
  const sendKey = "{Meta>}{Enter}{/Meta}";

  beforeEach(() => setOs("mac"));

  it("with no session and the panel hidden, ⌘↵ opens one pinned to the Target, shows the panel and types the command without Enter", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    const { send, text } = await firstBlock();
    expect(panel()).toBeNull();
    act(() => send.focus());
    await user.keyboard(sendKey);

    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);
    expect(m.terminalSpawn.mock.calls[0]!.slice(0, 2)).toEqual(["e1", "h1"]);
    await waitFor(() => expect(termIn(mainPane())?.pasted).toEqual([text]));
    // Nothing runs: no Enter is typed, and the pane has focus for the owner to check it and press Enter.
    expect(text).not.toMatch(/[\r\n]$/);
    expect(termIn(mainPane())!.typed).toEqual([]);
    await waitFor(() => expect(paneInput()).toHaveFocus());
  });

  it("with the panel shown, Send to terminal types into the open session and focuses its pane", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    const { send, text } = await firstBlock();
    await user.click(send);

    await waitFor(() => expect(termIn(mainPane())?.pasted).toEqual([text]));
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(paneInput()).toHaveFocus());
  });

  it("with the panel hidden, it shows the panel first and types into the session already open", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await user.click(within(panel()!).getByRole("button", { name: "Hide terminal" }));
    await waitFor(() => expect(panel()).toBeNull());

    const { send, text } = await firstBlock();
    act(() => send.focus());
    await user.keyboard(sendKey);
    await waitFor(() => expect(termIn(mainPane())?.pasted).toEqual([text]));
    expect(await termTabs()).toEqual(["[zzweb01]"]);
    expect(m.terminalSpawn).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(paneInput()).toHaveFocus());
  });

  it("goes to the split pane when it last had focus", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await act(() => useTerminalPanelStore.getState().split("e1", null, "h1"));
    expect(focusedSession("e1")).toBe("t2");
    const splitPane = () => document.getElementById("terminal-split-pane");

    const { send, text } = await firstBlock();
    await user.click(send);
    await waitFor(() => expect(termIn(splitPane())?.pasted).toEqual([text]));
    expect(termIn(mainPane())!.pasted).toEqual([]);
  });

  it("Copy stays the last action, and the key is listed under Command blocks in the Shortcuts popover", async () => {
    await mount("/e/e1/h/h1");
    const { send } = await firstBlock();
    const buttons = within(send.closest<HTMLElement>(".command-block__box")!).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label")?.split(":")[0])).toEqual(["Send to terminal", "Copy command"]);
    const blocks = usePageShortcutsStore.getState().surfaces.find((g) => g.title === "Command blocks");
    expect(blocks?.hints).toContainEqual(expect.objectContaining({ keys: SHORTCUTS.sendToTerminal, label: "send command to terminal" }));
  });
});

describe("Minimize (design spec §2.3, Minimized; RAV-219)", () => {
  const work = () => document.querySelector(".workspace-shell__work")!;
  const button = (name: string) => within(panel()!).getByRole("button", { name });
  const minimized = () => panel()?.getAttribute("data-minimized") === "true";
  const mainPane = () => document.getElementById("terminal-main-pane");
  const focusPage = () =>
    act(() => within(screen.getByRole("tablist", { name: "Open editors" })).getAllByRole("tab")[0]!.focus());

  /** e1's panel shown on two sessions, zzweb01 selected, then set to `height` with its top edge's End and arrows. */
  async function shownAt(user: ReturnType<typeof userEvent.setup>, height: number) {
    await mount("/e/e1/h/h1");
    await user.keyboard(toggleKey);
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]"]));
    await go("/e/e1/h/h2");
    await user.click(button("New terminal"));
    await waitFor(async () => expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]));
    await user.click(within(await terminals()).getByRole("tab", { name: "zzweb01" }));
    act(() => useTerminalPanelStore.getState().setHeight(height));
  }

  it("collapses to the header: tabs and actions stay, the panes go, and every session runs on", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    expect(minimized()).toBe(true);
    expect(mainPane()).toBeNull();
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    // Minimize becomes Restore, in the same place; the other actions stay.
    expect(button("Restore terminal")).toHaveFocus();
    expect(button("Maximize terminal")).toBeInTheDocument();
    expect(button("Hide terminal")).toBeInTheDocument();
    // Nothing to shoot: no pane is drawn.
    expect(button("Screenshot pane")).toBeDisabled();
    expect(m.terminalClose).not.toHaveBeenCalled();
    expect(rust.map((s) => s.id)).toEqual(["t1", "t2"]);
    // The height it had is kept for Restore.
    expect(useTerminalPanelStore.getState().height).toBe(440);
  });

  it("Restore brings back the height it had, never the default", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    await user.click(button("Restore terminal"));
    expect(minimized()).toBe(false);
    expect(within(panel()!).getByRole("separator", { name: "Resize terminal" })).toHaveAttribute("aria-valuenow", "440");
    expect(panel()).toHaveStyle({ "--terminal-h": "440px" });
    expect(mainPane()).not.toBeNull();
    expect(button("Minimize terminal")).toHaveFocus();
  });

  it("a click on any session tab restores it at the height it had and makes that tab active", async () => {
    const user = userEvent.setup();
    await shownAt(user, 280);
    await user.click(button("Minimize terminal"));
    await user.click(within(await terminals()).getByRole("tab", { name: "zzdb02" }));
    expect(minimized()).toBe(false);
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]);
    expect(within(panel()!).getByRole("separator", { name: "Resize terminal" })).toHaveAttribute("aria-valuenow", "280");
    // The tab already active restores too.
    await user.click(button("Minimize terminal"));
    await user.click(within(await terminals()).getByRole("tab", { name: "zzdb02" }));
    expect(minimized()).toBe(false);
    expect(await termTabs()).toEqual(["zzweb01", "[zzdb02]"]);
  });

  it("dragging the top edge up from the header restores it at the height it had, and the drag goes on from there", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    const edge = within(panel()!).getByRole("separator", { name: "Resize terminal" });
    expect(edge).toHaveAttribute("aria-valuenow", "36");
    Object.assign(edge, { setPointerCapture: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {} });
    // Down from the header does nothing.
    fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientY: 800 });
    fireEvent.pointerMove(edge, { pointerId: 1, clientY: 820 });
    expect(minimized()).toBe(true);
    // A pixel up restores it at the 440 it had, not at the minimum.
    fireEvent.pointerMove(edge, { pointerId: 1, clientY: 799 });
    expect(minimized()).toBe(false);
    expect(edge).toHaveAttribute("aria-valuenow", "440");
    expect(useTerminalPanelStore.getState().height).toBe(440);
    // The same drag goes on from there: 40 more up is 480.
    fireEvent.pointerMove(edge, { pointerId: 1, clientY: 759 });
    fireEvent.pointerUp(edge, { pointerId: 1, clientY: 759 });
    expect(edge).toHaveAttribute("aria-valuenow", "480");
  });

  it("one ↑ on the focused edge restores it at the height it had; ↓ and Home leave it minimized", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    const edge = within(panel()!).getByRole("separator", { name: "Resize terminal" });
    act(() => edge.focus());
    await user.keyboard("{ArrowDown}{Home}");
    expect(minimized()).toBe(true);
    await user.keyboard("{ArrowUp}");
    expect(minimized()).toBe(false);
    expect(edge).toHaveAttribute("aria-valuenow", "440");
  });

  it("Maximize from minimized goes full; leaving full goes back to minimized", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    await user.click(button("Maximize terminal"));
    expect(work()).toHaveClass("workspace-shell__work--terminal-max");
    expect(minimized()).toBe(false);
    expect(mainPane()).not.toBeNull();
    // Full shows Minimize, not a second Restore.
    expect(button("Minimize terminal")).toBeInTheDocument();
    await user.click(button("Restore terminal"));
    expect(work()).not.toHaveClass("workspace-shell__work--terminal-max");
    expect(minimized()).toBe(true);
    // ^⇧M from the page: the same round trip.
    focusPage();
    await user.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
    expect(work()).toHaveClass("workspace-shell__work--terminal-max");
    await user.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
    expect(minimized()).toBe(true);
    await user.click(button("Restore terminal"));
    expect(within(panel()!).getByRole("separator", { name: "Resize terminal" })).toHaveAttribute("aria-valuenow", "440");
  });

  it("a tab click or ←/→ while full keeps the minimized state, so leaving full still goes back to minimized", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    await user.click(button("Maximize terminal"));
    await user.click(within(await terminals()).getByRole("tab", { name: "zzdb02" }));
    act(() => within(panel()!).getByRole("tab", { name: "zzdb02" }).focus());
    await user.keyboard("{ArrowLeft}");
    expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]);
    await user.click(button("Restore terminal"));
    expect(work()).not.toHaveClass("workspace-shell__work--terminal-max");
    expect(minimized()).toBe(true);
  });

  it("Minimize from full leaves full and minimizes", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Maximize terminal"));
    await user.click(button("Minimize terminal"));
    expect(work()).not.toHaveClass("workspace-shell__work--terminal-max");
    expect(minimized()).toBe(true);
  });

  it("is kept per engagement, and across runs", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    expect(JSON.parse(localStorage.getItem(PANEL_MINIMIZED_KEY)!)).toEqual(["e1"]);
    await go("/e/e2");
    await waitFor(async () => expect(await termTabs()).toEqual(["[zsh]"]));
    expect(minimized()).toBe(false);
    await go("/e/e1/h/h1");
    await waitFor(async () => expect(await termTabs()).toEqual(["[zzweb01]", "zzdb02"]));
    expect(minimized()).toBe(true);
    // A lock forgets the tabs, not the state.
    act(() => useTerminalPanelStore.getState().reset());
    expect(useTerminalPanelStore.getState().minimized).toEqual({ e1: true });
  });

  it("^` from the page restores it and focuses the pane, since a pane can't take keys out of view", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    focusPage();
    await user.keyboard(toggleKey);
    expect(minimized()).toBe(false);
    await waitFor(() => expect(paneInput()).toHaveFocus());
    expect(within(panel()!).getByRole("separator", { name: "Resize terminal" })).toHaveAttribute("aria-valuenow", "440");
  });

  it("Send to terminal restores it before typing into the pane", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    await act(() => useTerminalPanelStore.getState().sendToTerminal("e1", "h1", "id"));
    await waitFor(() => expect(h.terms.find((x) => x.textarea && mainPane()?.contains(x.textarea))?.pasted).toEqual(["id"]));
    expect(minimized()).toBe(false);
  });

  it("New terminal restores it at the height it had, then focuses the new pane", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    await user.click(button("New terminal"));
    await waitFor(async () => expect(await termTabs()).toHaveLength(3));
    expect(minimized()).toBe(false);
    expect(within(panel()!).getByRole("separator", { name: "Resize terminal" })).toHaveAttribute("aria-valuenow", "440");
    await waitFor(() => expect(paneInput()).toHaveFocus());
  });

  it("Split pane's session pick restores it at the height it had, then focuses the split pane", async () => {
    const user = userEvent.setup();
    await shownAt(user, 440);
    await user.click(button("Minimize terminal"));
    await user.click(button("Split pane"));
    expect(minimized()).toBe(true);
    await user.click(screen.getByRole("menuitem", { name: "New terminal" }));
    const split = await screen.findByRole("region", { name: /^Split pane/ });
    expect(minimized()).toBe(false);
    expect(within(panel()!).getByRole("separator", { name: "Resize terminal" })).toHaveAttribute("aria-valuenow", "440");
    await waitFor(() => expect(split.querySelector("textarea")).toHaveFocus());
  });
});
