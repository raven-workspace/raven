import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { useLogEntryStore } from "../features/capture/useLogEntryStore";
import { discardNotes, resetNotesStore } from "../features/notes/useNotesStore";
import { threadCountsMemory } from "../features/notes/useThreadCounts";
import { api } from "../lib/api";
import { reportError } from "../lib/lockSignal";
import { RavenError } from "../types/errors";
import { usePageShortcutsStore } from "../ui/pageShortcuts";
import { makeQueryClient } from "../lib/queryClient";
import type { Engagement } from "../types/engagement";
import type { Host } from "../types/host";
import type { Note, RuledOut } from "../types/notes";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const E1: Engagement = {
  id: "e1", name: "Lab A", kind: "lab", client: null, subLabel: null, scopeCidrs: ["10.10.10.0/24"],
  domain: null, startsAt: null, endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active",
  createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const H1: Host = {
  id: "h1", engagementId: "e1", name: "SRV11", ip: "10.10.10.5", os: "linux", boardColumn: "vulnerability-detection",
  boardManual: false, dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: "none", createdAt: 1, updatedAt: 1,
};

const stored: Record<string, Note> = {};
const k = (h: string | null) => h ?? "";
function setStored(hostId: string | null, body: string, priv = false) {
  stored[k(hostId)] = { ownerId: hostId ?? "e1", engagementId: "e1", hostId, body, private: priv, updatedAt: 5 };
}
const all = () => Object.values(stored);

let qc: QueryClient;
let ruled: RuledOut[] = [];
function mount(path: string) {
  qc = makeQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  resetNotesStore();
  useLogEntryStore.getState().reset();
  for (const key of Object.keys(stored)) delete stored[key];
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.vaultLock.mockResolvedValue(null);
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
  m.engagementsList.mockResolvedValue([E1]);
  m.engagementGet.mockResolvedValue(E1);
  m.engagementsProgress.mockResolvedValue({});
  m.hostsList.mockResolvedValue([H1]);
  m.servicesList.mockResolvedValue([]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.logList.mockResolvedValue([]);
  m.notesList.mockImplementation(async () => all());
  m.notesGet.mockImplementation(async (_e, hostId) => stored[k(hostId)] ?? { ownerId: hostId ?? "e1", engagementId: "e1", hostId, body: "", private: false, updatedAt: 0 });
  m.noteSave.mockImplementation(async (_e, hostId, body, isPrivate) => {
    setStored(hostId, body, isPrivate);
    return stored[k(hostId)]!;
  });
  ruled = [];
  m.ruledOutList.mockImplementation(async () => [...ruled]);
  m.ruledOutCreate.mockImplementation(async (input) => {
    const r: RuledOut = {
      id: `r${ruled.length + 1}`, engagementId: input.engagementId, hostId: input.hostId ?? null, text: input.text, reason: input.reason,
      private: input.private ?? false, sourceKind: null, sourceId: null, createdAt: 1,
    };
    ruled.push(r);
    return r;
  });
  m.ruledOutDelete.mockImplementation(async (id) => {
    ruled = ruled.filter((r) => r.id !== id);
    return null;
  });
});

const ruledOut = (o: Partial<RuledOut>): RuledOut => ({
  id: "rx", engagementId: "e1", hostId: "h1", text: "x", reason: "", private: false, sourceKind: null, sourceId: null, createdAt: 1, ...o,
});

async function openPanel(user: ReturnType<typeof userEvent.setup>, path: string) {
  mount(path);
  await screen.findByText("Lab A");
  await user.keyboard("n");
  const p = await screen.findByRole("complementary", { name: /Notes/ });
  const ta = (await within(p).findByLabelText("Notes")) as HTMLTextAreaElement;
  await vi.waitFor(() => expect(ta).not.toHaveAttribute("readonly"));
  return { p, ta };
}

describe("open threads", () => {
  it('a "? " line shows a dot on the board card, the sidebar and a count on the strip', async () => {
    setStored("h1", "x\n? why 8080\n? who owns the share");
    setStored(null, "? is the DC reachable");
    const { container } = mount("/e/e1");
    await screen.findByText("Lab A");
    await vi.waitFor(() => expect(container.querySelector('[data-host-id="h1"]')).not.toBeNull());
    const card = container.querySelector<HTMLElement>('[data-host-id="h1"]')!;
    expect(await within(card).findByLabelText("2 open threads")).toBeInTheDocument();
    const strip = screen.getByRole("status", { name: "Engagement status" });
    expect(await within(strip).findByLabelText("Threads 3")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Engagement" })).getByLabelText("2 open threads")).toBeInTheDocument();
  });

  it("the host header shows the host's thread count", async () => {
    setStored("h1", "x\n? why 8080\n? who owns the share");
    setStored(null, "? not this host's");
    mount("/e/e1/h/h1");
    expect(await screen.findByText("2 threads")).toBeInTheDocument();
  });

  it("an unsaved thread counts right away", async () => {
    const user = userEvent.setup();
    const { ta } = await openPanel(user, "/e/e1/h/h1");
    fireEvent.change(ta, { target: { value: "? typed" } });
    expect(await screen.findByText("1 thread")).toBeInTheDocument();
  });

  it("after a lock the thread-count caches hold no note body, saved or pending (T10-R1)", async () => {
    setStored("h1", "? saved secret");
    const user = userEvent.setup();
    const { ta } = await openPanel(user, "/e/e1/h/h1");
    expect(await screen.findByText("1 thread")).toBeInTheDocument();
    fireEvent.change(ta, { target: { value: "? pending secret" } });
    await vi.waitFor(() => expect(threadCountsMemory()).toContain("? pending secret"));
    expect(threadCountsMemory()).toContain("? saved secret");
    act(() => reportError(new RavenError("locked", "locked")));
    await screen.findByLabelText("Password");
    const left = threadCountsMemory();
    expect(left).not.toContain("? saved secret");
    expect(left).not.toContain("? pending secret");
  });

  it("the dashboard card shows the engagement's total", async () => {
    setStored("h1", "? a\n? b");
    mount("/");
    // A labelled count, like the status strip: "Threads" then "2".
    expect((await screen.findByText("Threads")).nextSibling).toHaveTextContent("2");
  });

  it("closing as dead end requires a reason and creates a ruled-out item", async () => {
    setStored("h1", "keep\n? try the upload form", true);
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1/h/h1");
    await user.click(await within(p).findByRole("button", { name: "Close thread: try the upload form" }));
    const d = await screen.findByRole("dialog");
    await user.click(within(d).getByRole("radio", { name: "Dead end" }));
    const confirm = within(d).getByRole("button", { name: "Close ↩" });
    await user.click(confirm);
    expect(m.noteSave).not.toHaveBeenCalled();
    await user.type(within(d).getByLabelText("Reason"), "filter blocks php");
    await user.click(confirm);
    await vi.waitFor(() =>
      expect(m.ruledOutCreate).toHaveBeenCalledWith({
        engagementId: "e1", hostId: "h1", text: "try the upload form", reason: "filter blocks php", private: true,
      }),
    );
    expect(m.noteSave).toHaveBeenCalledWith("e1", "h1", "keep\n✗ try the upload form", true);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(p).getByLabelText("Notes")).toHaveValue("keep\n✗ try the upload form");
  });

  it("a thread closed as a dead end shows under Ruled out in the panel, private marked", async () => {
    setStored("h1", "? try the upload form", true);
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1/h/h1");
    await user.click(await within(p).findByRole("button", { name: "Close thread: try the upload form" }));
    const d = await screen.findByRole("dialog");
    await user.click(within(d).getByRole("radio", { name: "Dead end" }));
    await user.type(within(d).getByLabelText("Reason"), "filter blocks php");
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    const list = await within(p).findByRole("region", { name: "Ruled out" });
    expect(within(list).getByText("try the upload form")).toBeInTheDocument();
    expect(within(list).getByText("filter blocks php")).toBeInTheDocument();
    expect(within(list).getByText("Private")).toBeInTheDocument();
  });

  it("a hand-written ruled-out item can be deleted; a verdict's own item can't, and each scope lists its own", async () => {
    ruled = [
      ruledOut({ id: "r1", text: "upload form", reason: "filter blocks php" }),
      ruledOut({ id: "r2", text: "8080/tcp http", reason: "default page", sourceKind: "service", sourceId: "s1" }),
      ruledOut({ id: "r3", hostId: null, text: "AS-REP roasting", reason: "no users without preauth" }),
    ];
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1/h/h1");
    const list = await within(p).findByRole("region", { name: "Ruled out" });
    expect(within(list).queryByText("AS-REP roasting")).toBeNull();
    expect(within(list).getByText("From a service's dead-end verdict")).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "Delete ruled-out item: 8080/tcp http" })).toBeNull();
    await user.click(within(list).getByRole("button", { name: "Delete ruled-out item: upload form" }));
    const d = await screen.findByRole("dialog", { name: 'Delete "upload form" from ruled out?' });
    await user.click(within(d).getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => expect(within(p).queryByText("upload form")).toBeNull());
    expect(m.ruledOutDelete).toHaveBeenCalledWith("r1");
    // The engagement's note lists the engagement-level item.
    await user.click(within(p).getByRole("button", { name: "Engagement" }));
    expect(await within(p).findByText("AS-REP roasting")).toBeInTheDocument();
  });

  it("panned out rewrites the line and creates no ruled-out item", async () => {
    setStored(null, "? is smb signing off");
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1");
    await user.click(await within(p).findByRole("button", { name: /Close thread: is smb/ }));
    const d = await screen.findByRole("dialog");
    await user.click(within(d).getByRole("radio", { name: "Panned out" }));
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    await vi.waitFor(() => expect(m.noteSave).toHaveBeenCalledWith("e1", null, "✓ is smb signing off", false));
    expect(m.ruledOutCreate).not.toHaveBeenCalled();
  });

  it("when the ruled-out create fails the dialog says the line is already rewritten", async () => {
    setStored(null, "? dead");
    m.ruledOutCreate.mockRejectedValue(new Error("disk full"));
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1");
    await user.click(await within(p).findByRole("button", { name: /Close thread: dead/ }));
    const d = await screen.findByRole("dialog");
    await user.click(within(d).getByRole("radio", { name: "Dead end" }));
    await user.type(within(d).getByLabelText("Reason"), "nope");
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    expect(await within(d).findByRole("alert")).toHaveTextContent(/already.*✗.*disk full/s);
    expect(m.noteSave).toHaveBeenCalledWith("e1", null, "✗ dead", false);
  });

  async function openDead(user: ReturnType<typeof userEvent.setup>, p: HTMLElement, name: RegExp) {
    await user.click(await within(p).findByRole("button", { name }));
    const d = await screen.findByRole("dialog");
    await user.click(within(d).getByRole("radio", { name: "Dead end" }));
    await user.type(within(d).getByLabelText("Reason"), "nope");
    return d;
  }

  it("a failed save while closing as dead end keeps the dialog and the reason, and a retry saves then creates the ruled-out item once", async () => {
    setStored(null, "? flaky");
    m.noteSave.mockRejectedValueOnce(new Error("disk busy"));
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1");
    const d = await openDead(user, p, /Close thread: flaky/);
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    expect(await within(d).findByRole("alert")).toHaveTextContent(/disk busy/);
    expect(m.ruledOutCreate).not.toHaveBeenCalled();
    expect(within(d).getByLabelText("Reason")).toHaveValue("nope");
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    await vi.waitFor(() => expect(m.ruledOutCreate).toHaveBeenCalledTimes(1));
    expect(m.ruledOutCreate).toHaveBeenCalledWith(expect.objectContaining({ text: "flaky", reason: "nope" }));
    expect(m.noteSave).toHaveBeenLastCalledWith("e1", null, "✗ flaky", false);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("a lock between the save and the create creates nothing", async () => {
    setStored(null, "? locked");
    m.noteSave.mockImplementation(async (_e, hostId, body, isPrivate) => {
      discardNotes();
      return { ownerId: "e1", engagementId: "e1", hostId, body, private: isPrivate, updatedAt: 9 };
    });
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1");
    const d = await openDead(user, p, /Close thread: locked/);
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    await vi.waitFor(() => expect(m.noteSave).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(m.ruledOutCreate).not.toHaveBeenCalled();
  });

  it("refuses when the line changed since the dialog opened", async () => {
    setStored(null, "? moved");
    const user = userEvent.setup();
    const { p, ta } = await openPanel(user, "/e/e1");
    const d = await openDead(user, p, /Close thread: moved/);
    fireEvent.change(ta, { target: { value: "no longer a thread" } });
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    expect(await within(d).findByRole("alert")).toHaveTextContent(/That line changed/);
    expect(m.ruledOutCreate).not.toHaveBeenCalled();
    expect(m.noteSave).not.toHaveBeenCalledWith("e1", null, expect.stringContaining("✗"), false);
  });

  it("?+ right after the ? closes the thread as panned out on the spot, with no popover", async () => {
    setStored(null, "keep\n? is smb signing off");
    const user = userEvent.setup();
    const { ta } = await openPanel(user, "/e/e1");
    await user.type(ta, "+", { initialSelectionStart: 6, initialSelectionEnd: 6 });
    expect(ta).toHaveValue("keep\n✓ is smb signing off");
    // The caret stays where it was before the key, after the mark.
    expect(ta.selectionStart).toBe(6);
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(m.noteSave).toHaveBeenCalledWith("e1", null, "keep\n✓ is smb signing off", false), { timeout: 2000 });
    expect(m.ruledOutCreate).not.toHaveBeenCalled();
  });

  it("+ or x anywhere else on the line is just text", async () => {
    setStored(null, "? a\nb");
    const user = userEvent.setup();
    const { ta } = await openPanel(user, "/e/e1");
    await user.type(ta, "+", { initialSelectionStart: 3, initialSelectionEnd: 3 });
    expect(ta).toHaveValue("? a+\nb");
    await user.type(ta, "x", { initialSelectionStart: 6, initialSelectionEnd: 6 });
    expect(ta).toHaveValue("? a+\nbx");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a paste or an undo that puts + or x after the ? leaves the line as text", async () => {
    setStored(null, "? a");
    const user = userEvent.setup();
    const { ta } = await openPanel(user, "/e/e1");
    fireEvent.input(ta, { target: { value: "?x a" }, inputType: "insertFromPaste" });
    expect(ta).toHaveValue("?x a");
    fireEvent.input(ta, { target: { value: "? a" }, inputType: "deleteContentBackward" });
    fireEvent.input(ta, { target: { value: "?+ a" }, inputType: "historyUndo" });
    expect(ta).toHaveValue("?+ a");
    expect(screen.queryByRole("dialog")).toBeNull();
    // The same key typed does act.
    fireEvent.input(ta, { target: { value: "? a" }, inputType: "deleteContentBackward" });
    fireEvent.input(ta, { target: { value: "?+ a" }, inputType: "insertText" });
    expect(ta).toHaveValue("✓ a");
  });

  it("?x opens the popover on Dead end with focus in Reason; ↩ closes the thread and files the reason", async () => {
    setStored("h1", "keep\n? backup.py imports a writable lib", true);
    const user = userEvent.setup();
    const { p, ta } = await openPanel(user, "/e/e1/h/h1");
    await user.type(ta, "x", { initialSelectionStart: 6, initialSelectionEnd: 6 });
    const d = await screen.findByRole("dialog", { name: "Close thread: backup.py imports a writable lib" });
    // The x shows in the note while the popover is open; the note stays on screen around it.
    expect(ta).toHaveValue("keep\n?x backup.py imports a writable lib");
    expect(within(d).getByRole("radio", { name: "Dead end" })).toBeChecked();
    expect(within(d).getByLabelText("Reason")).toHaveFocus();
    expect(within(d).getByRole("switch", { name: "Private" })).toBeChecked();
    // Reason is required: Close ↩ with none closes nothing and puts focus back in Reason.
    await user.click(within(d).getByRole("button", { name: "Close ↩" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(d).getByLabelText("Reason")).toHaveFocus();
    await user.keyboard("www-data can't write it{Enter}");
    await vi.waitFor(() =>
      expect(m.ruledOutCreate).toHaveBeenCalledWith({
        engagementId: "e1", hostId: "h1", text: "backup.py imports a writable lib", reason: "www-data can't write it", private: true,
      }),
    );
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ta).toHaveValue("keep\n✗ backup.py imports a writable lib");
    expect(ta).toHaveFocus();
    expect(ta.selectionStart).toBe(6);
    expect(m.noteSave).not.toHaveBeenCalledWith("e1", "h1", expect.stringContaining("?x"), expect.anything());
    expect(p).toBeInTheDocument();
  });

  it("Esc on ?x's popover only cancels: the line reads ? again, the caret is back after it, the notes stay open", async () => {
    setStored(null, "keep\n? backup.py");
    const user = userEvent.setup();
    const { p, ta } = await openPanel(user, "/e/e1");
    await user.type(ta, "x", { initialSelectionStart: 6, initialSelectionEnd: 6 });
    await screen.findByRole("dialog");
    await user.keyboard("half a reason{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ta).toHaveValue("keep\n? backup.py");
    expect(ta).toHaveFocus();
    expect(ta.selectionStart).toBe(6);
    expect(p).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 700)));
    expect(m.noteSave).not.toHaveBeenCalled();
    expect(m.ruledOutCreate).not.toHaveBeenCalled();
  });

  it("the Close button opens the popover on Panned out; Esc cancels back onto the button, the notes stay open", async () => {
    setStored(null, "? is smb signing off");
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1");
    const close = await within(p).findByRole("button", { name: "Close thread: is smb signing off" });
    await user.click(close);
    const d = await screen.findByRole("dialog");
    expect(within(d).getByRole("radio", { name: "Panned out" })).toBeChecked();
    // Panned out asks nothing more: no Reason, no Private.
    expect(within(d).queryByLabelText("Reason")).toBeNull();
    expect(within(d).queryByRole("switch")).toBeNull();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(close).toHaveFocus();
    expect(p).toBeInTheDocument();
    expect(m.noteSave).not.toHaveBeenCalled();
  });

  it("on Panned out, Close ↩ stays at the right of row 2, where it sits on Dead end (design §2.8)", async () => {
    setStored(null, "? is smb signing off");
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1");
    await user.click(await within(p).findByRole("button", { name: "Close thread: is smb signing off" }));
    const d = await screen.findByRole("dialog");
    const submit = () => within(d).getByRole("button", { name: "Close ↩" });
    const row = submit().parentElement!;
    expect(row).toHaveClass("close-thread__row");
    // Panned out: Close ↩ alone in row 2.
    expect([...row.children]).toEqual([submit()]);
    await user.click(within(d).getByRole("radio", { name: "Dead end" }));
    // Dead end: Reason, then Close ↩, in the same row.
    expect([...row.children]).toEqual([within(d).getByLabelText("Reason"), submit()]);
    await user.click(within(d).getByRole("radio", { name: "Panned out" }));
    expect([...row.children]).toEqual([submit()]);
    // jsdom lays nothing out: the button keeps the row's second, right-hand column either way.
    const css = readFileSync("src/features/notes/CloseThreadPopover/CloseThreadPopover.scss", "utf8");
    expect(css).toMatch(/\.close-thread__row \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/);
    expect(css).toMatch(/\.close-thread__submit \{[^}]*grid-column: 2;/);
  });

  it("↩ on the Panned out segment closes the thread", async () => {
    setStored(null, "? is smb signing off");
    const user = userEvent.setup();
    const { p } = await openPanel(user, "/e/e1");
    await user.click(await within(p).findByRole("button", { name: "Close thread: is smb signing off" }));
    const d = await screen.findByRole("dialog");
    within(d).getByRole("radio", { name: "Panned out" }).focus();
    await user.keyboard("{Enter}");
    await vi.waitFor(() => expect(m.noteSave).toHaveBeenCalledWith("e1", null, "✓ is smb signing off", false));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("lists ?+ and ?x in the Shortcuts popover's Notes group while a note is open", async () => {
    const user = userEvent.setup();
    await openPanel(user, "/e/e1");
    const notes = usePageShortcutsStore.getState().surfaces.find((g) => g.title === "Notes");
    expect(notes?.hints.map((h) => [h.keys, h.label])).toEqual([
      ["?+", "close thread, panned out"],
      ["?x", "close thread, dead end"],
    ]);
  });

  it("⌘/ toggles the prefix on the caret line", async () => {
    const user = userEvent.setup();
    const { ta } = await openPanel(user, "/e/e1");
    fireEvent.change(ta, { target: { value: "one\ntwo\nthree" } });
    ta.setSelectionRange(5, 5); // inside "two"
    fireEvent.keyDown(ta, { key: "/", metaKey: true });
    expect(ta).toHaveValue("one\n? two\nthree");
    expect(ta.selectionStart).toBe(7);
    fireEvent.keyDown(ta, { key: "/", metaKey: true });
    expect(ta).toHaveValue("one\ntwo\nthree");
    expect(ta.selectionStart).toBe(5);
    await vi.waitFor(() => expect(m.noteSave).toHaveBeenCalledWith("e1", null, "one\ntwo\nthree", false), { timeout: 2000 });
  });

  it("⌘/ works on non-US layouts: the physical slash key, or / typed with Shift", async () => {
    const user = userEvent.setup();
    const { ta } = await openPanel(user, "/e/e1");
    fireEvent.change(ta, { target: { value: "one" } });
    ta.setSelectionRange(1, 1);
    // Canadian CSA: the key right of "." types "é", but it is the US slash key.
    fireEvent.keyDown(ta, { key: "é", code: "Slash", metaKey: true });
    expect(ta).toHaveValue("? one");
    // A layout where "/" needs Shift.
    fireEvent.keyDown(ta, { key: "/", code: "Digit7", metaKey: true, shiftKey: true });
    expect(ta).toHaveValue("one");
    // ⌘? (Shift on the US slash key) stays free for macOS Help.
    fireEvent.keyDown(ta, { key: "?", code: "Slash", metaKey: true, shiftKey: true });
    expect(ta).toHaveValue("one");
  });
});
