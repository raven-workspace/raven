import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLogEntryStore } from "../features/capture/useLogEntryStore";
import { useNotesStore } from "../features/notes/useNotesStore";
import { EXPLORER_KEY, useExplorerStore } from "../features/workspace/useExplorerStore";
import { useTargetStore } from "../features/workspace/useTargetStore";
import { WorkspaceShell } from "../features/workspace/WorkspaceShell/WorkspaceShell";
import { api } from "../lib/api";
import type { Engagement } from "../types/engagement";
import type { Finding } from "../types/findings";
import type { Host } from "../types/host";
import type { LogEntry } from "../types/log";
import type { Note } from "../types/notes";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const hostOf = (id: string, name: string, ip: string, over: Partial<Host> = {}) =>
  ({ id, name, ip, engagementId: "e1", boardColumn: "information-gathering", access: "none", ...over }) as Host;
const finding = (id: string, title: string, severity: Finding["severity"], hostIds: string[] = []) =>
  ({ id, title, severity, cvssScore: null, hostIds }) as unknown as Finding;

/** Shows the route in view, so a test can see where a click went. */
function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<WorkspaceShell />}>
            <Route path="e/:id" element={<Where />} />
            <Route path="e/:id/s/:section" element={<Where />} />
            <Route path="e/:id/h/:hostId" element={<Where />} />
            <Route path="e/:id/log/:hostId" element={<Where />} />
            <Route path="e/:id/f/:findingId" element={<Where />} />
            <Route path="e/:id/notes/:hostId?" element={<Where />} />
            <Route path="e/:id/log-entry" element={<Where />} />
            <Route path="e/:id/new-finding/:hostId?" element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const explorer = () => within(screen.getByRole("complementary", { name: "Explorer" }));
const tree = () => within(screen.getByRole("tree", { name: "Engagement" }));
const where = () => screen.getByTestId("where");
/** A tree item by its accessible name; a host by its name alone. */
const item = (name: string | RegExp) => tree().findByRole("treeitem", { name: typeof name === "string" && !/^(Log|Notes)$/.test(name) ? new RegExp(`^${name}`) : name });
const host = (name: string) => tree().findByRole("treeitem", { name: new RegExp(`^${name}, `) });
const rowOf = (el: HTMLElement) => el.querySelector<HTMLElement>(":scope > .explorer__row")!;
/** The visible items, top to bottom, by accessible name. */
const visible = () => tree().getAllByRole("treeitem").map((t) => t.getAttribute("aria-label"));
const selected = () => tree().queryAllByRole("treeitem", { selected: true }).map((t) => t.getAttribute("aria-label"));
const ENGAGEMENT = "OSCP exam sim 2";
const FORGE = "forge, 10.10.11.42, Privilege escalation, user access";
const WEB02 = "web02, 10.10.11.51, Information gathering, root access";
const DB01 = "db01, 10.10.11.60, Information gathering";

beforeEach(() => {
  localStorage.clear();
  useExplorerStore.setState({ open: true, folders: {}, addingHost: false });
  m.engagementsList.mockResolvedValue([{ id: "e1", name: ENGAGEMENT, status: "active", kind: "lab" } as Engagement]);
  m.engagementGet.mockResolvedValue({ id: "e1", name: ENGAGEMENT, status: "active", kind: "lab" } as Engagement);
  m.hostsList.mockResolvedValue([
    hostOf("h1", "forge", "10.10.11.42", { access: "user", boardColumn: "privilege-escalation" }),
    hostOf("h2", "web02", "10.10.11.51", { access: "root" }),
    hostOf("h3", "db01", "10.10.11.60"),
  ]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.notesList.mockResolvedValue([
    { ownerId: "e1", engagementId: "e1", hostId: null, body: "scope", private: false, updatedAt: 1 },
    { ownerId: "h1", engagementId: "e1", hostId: "h1", body: "admin panel", private: false, updatedAt: 1 },
  ] as Note[]);
  m.logList.mockResolvedValue([{ id: "l1", hostIds: ["h2"] }, { id: "l2", hostIds: [] }] as LogEntry[]);
  m.findingsList.mockResolvedValue([
    finding("f1", "Sudo rule allows script edit", "medium", ["h1"]),
    finding("f2", "SSRF in upload URL fetch", "high", ["h1"]),
  ]);
});

afterEach(() => {
  useTargetStore.getState().reset();
  useExplorerStore.getState().reset();
  useLogEntryStore.getState().reset();
  useNotesStore.setState({ open: false });
});

describe("Explorer tree (design §1.4)", () => {
  it("the engagement at the root, open, with its Log and Notes, then the hosts, folded", async () => {
    renderAt("/e/e1/s/credentials");
    await host("db01");
    expect(await item(ENGAGEMENT)).toHaveAttribute("aria-expanded", "true");
    expect(visible()).toEqual([ENGAGEMENT, "Log", "Notes", FORGE, WEB02, DB01]);
    for (const h of [FORGE, WEB02, DB01]) expect(tree().getByRole("treeitem", { name: h })).toHaveAttribute("aria-expanded", "false");
    // Services stay on the host page.
    expect(explorer().queryByText("ftp")).toBeNull();
  });

  it("a host row: glyph, name over IP and the small access chip; none when no access is held", async () => {
    renderAt("/e/e1/s/credentials");
    const forge = rowOf(await host("forge"));
    expect(forge).toHaveTextContent("forgeuser10.10.11.42");
    expect(within(forge).getByRole("img", { name: "Privilege escalation" })).toBeInTheDocument();
    expect(within(forge).getByText("user")).toHaveClass("chip", "chip--accent", "chip--sm");
    expect(forge).toHaveAttribute("title", "forge");
    expect(rowOf(await host("db01"))).toHaveTextContent(/^db0110\.10\.11\.60$/);
  });

  it("a host opens on the items it has: Log once logged, Notes once written, Findings with its count and titles", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/credentials");
    const forge = await host("forge");
    await user.click(forge.querySelector(".explorer__caret")!);
    expect(forge).toHaveAttribute("aria-expanded", "true");
    expect(within(forge).getAllByRole("treeitem").map((t) => t.getAttribute("aria-label"))).toEqual([
      "Notes",
      "Findings, 2",
      "SSRF in upload URL fetch",
      "Sudo rule allows script edit",
    ]);
    expect(rowOf(within(forge).getByRole("treeitem", { name: "Findings, 2" }))).toHaveTextContent("Findings2");
    const ssrf = rowOf(within(forge).getByRole("treeitem", { name: "SSRF in upload URL fetch" }));
    expect(ssrf).toHaveAttribute("title", "SSRF in upload URL fetch");
    // An indent guide per ancestor below the engagement: the host's, then Findings'.
    expect(ssrf.querySelectorAll(".explorer__guide")).toHaveLength(2);
    expect(rowOf(within(forge).getByRole("treeitem", { name: "Notes" })).querySelectorAll(".explorer__guide")).toHaveLength(1);
    // The caret only folds: the page in view stays.
    expect(where().textContent).toBe("/e/e1/s/credentials");
    const web02 = await host("web02");
    await user.click(web02.querySelector(".explorer__caret")!);
    expect(within(web02).getAllByRole("treeitem").map((t) => t.getAttribute("aria-label"))).toEqual(["Log"]);
    await user.click(forge.querySelector(".explorer__caret")!);
    await waitFor(() => expect(within(forge).queryAllByRole("treeitem")).toEqual([]));
    expect(where().textContent).toBe("/e/e1/s/credentials");
  });

  it("the engagement row folds and unfolds the tree on a click anywhere, and opens nothing", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/credentials");
    const root = await item(ENGAGEMENT);
    await user.click(rowOf(root));
    expect(root).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(visible()).toEqual([ENGAGEMENT]));
    expect(where().textContent).toBe("/e/e1/s/credentials");
    await user.click(rowOf(root));
    expect(visible()).toEqual([ENGAGEMENT, "Log", "Notes", FORGE, WEB02, DB01]);
  });

  it("every other row opens its page in a tab: a host (and Target), the logs, the notes, a finding", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1");
    await user.click(rowOf(await host("web02")));
    expect(where().textContent).toBe("/e/e1/h/h2");
    expect(useTargetStore.getState().byEngagement.e1).toBe("h2");
    await user.click(rowOf(tree().getAllByRole("treeitem", { name: "Log" })[0]!));
    expect(where().textContent).toBe("/e/e1/s/log");
    await user.click(rowOf(tree().getAllByRole("treeitem", { name: "Notes" })[0]!));
    expect(where().textContent).toBe("/e/e1/notes");
    const web02 = await host("web02");
    await user.click(web02.querySelector(".explorer__caret")!);
    await user.click(rowOf(within(web02).getByRole("treeitem", { name: "Log" })));
    // A host's log is its own tab, "Log: web02" (design §2.7), beside the engagement's.
    expect(where().textContent).toBe("/e/e1/log/h2");
    const forge = await host("forge");
    await user.click(forge.querySelector(".explorer__caret")!);
    await user.click(rowOf(within(forge).getByRole("treeitem", { name: "Notes" })));
    expect(where().textContent).toBe("/e/e1/notes/h1");
    // A host's notes make it Target, as its page does.
    expect(useTargetStore.getState().byEngagement.e1).toBe("h1");
    await user.click(rowOf(within(forge).getByRole("treeitem", { name: "SSRF in upload URL fetch" })));
    expect(where().textContent).toBe("/e/e1/f/f2");
    // Opening a page twice focuses its tab: never a second one.
    await user.click(rowOf(await host("web02")));
    expect(screen.getAllByRole("tab", { name: "web02" })).toHaveLength(1);
  });

  it("the Findings folder has no page: a click folds it", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    const forge = await host("forge");
    await user.click(forge.querySelector(".explorer__caret")!);
    const folder = within(forge).getByRole("treeitem", { name: "Findings, 2" });
    expect(folder).toHaveAttribute("aria-expanded", "true");
    await user.click(rowOf(folder));
    expect(folder).toHaveAttribute("aria-expanded", "false");
    expect(where().textContent).toBe("/e/e1/h/h1");
  });

  it("Enter and Space fold and unfold the Findings folder, as a click does (design §1.4, Opening)", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    const forge = await host("forge");
    await user.click(forge.querySelector(".explorer__caret")!);
    const folder = within(forge).getByRole("treeitem", { name: "Findings, 2" });
    forge.focus();
    await user.keyboard("{ArrowRight}");
    while (document.activeElement !== folder && forge.contains(document.activeElement)) await user.keyboard("{ArrowDown}");
    expect(folder).toHaveFocus();
    expect(folder).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Enter}");
    expect(folder).toHaveAttribute("aria-expanded", "false");
    await user.keyboard(" ");
    expect(folder).toHaveAttribute("aria-expanded", "true");
    expect(where().textContent).toBe("/e/e1/h/h1");
  });

  it("the row whose tab is active is selected: Board the engagement, then the host, note, log or finding", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1");
    await host("forge");
    await waitFor(() => expect(selected()).toEqual([ENGAGEMENT]));
    expect(rowOf(await item(ENGAGEMENT))).toHaveAttribute("data-selected");
    await user.click(rowOf(await host("forge")));
    expect(selected()).toEqual([FORGE]);
    await user.click(rowOf(tree().getAllByRole("treeitem", { name: "Log" })[0]!));
    expect(selected()).toEqual(["Log"]);
    await user.click(screen.getByRole("tab", { name: "forge" }));
    expect(selected()).toEqual([FORGE]);
  });

  it("a host's log tab selects that host's Log row, the engagement's Log its own (design §2.7)", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/log");
    const web02 = await host("web02");
    if (web02.getAttribute("aria-expanded") !== "true") await user.click(web02.querySelector(".explorer__caret")!);
    const web02Log = within(web02).getByRole("treeitem", { name: "Log" });
    const engagementLog = tree().getAllByRole("treeitem", { name: "Log" })[0]!;
    await waitFor(() => expect(engagementLog).toHaveAttribute("aria-selected", "true"));
    expect(web02Log).toHaveAttribute("aria-selected", "false");
    await user.click(rowOf(web02Log));
    expect(where().textContent).toBe("/e/e1/log/h2");
    expect(web02Log).toHaveAttribute("aria-selected", "true");
    expect(engagementLog).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "Log: web02" })).toHaveAttribute("aria-selected", "true");
    // Both stay open, side by side: the engagement's tab still selects its own row.
    await user.click(screen.getByRole("tab", { name: "Log" }));
    expect(engagementLog).toHaveAttribute("aria-selected", "true");
    expect(web02Log).toHaveAttribute("aria-selected", "false");
  });

  it("a tab with no row selects nothing: the log entry tab, Credentials", async () => {
    renderAt("/e/e1/s/credentials");
    await host("forge");
    expect(selected()).toEqual([]);
    useExplorerStore.getState().reset();
  });

  it("opening a page reveals its row, as VS Code's Explorer does; a fold afterwards holds", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/f/f2");
    const forge = await host("forge");
    await waitFor(() => expect(forge).toHaveAttribute("aria-expanded", "true"));
    expect(selected()).toEqual(["SSRF in upload URL fetch"]);
    await user.click(forge.querySelector(".explorer__caret")!);
    expect(forge).toHaveAttribute("aria-expanded", "false");
    expect(selected()).toEqual([]);
  });

  it("the keys are the WAI-ARIA tree's: arrows move and fold, Home and End, Enter opens", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    await waitFor(() => expect(selected()).toEqual([FORGE]));
    // One tab stop, on the selected row.
    const forge = await host("forge");
    expect(forge).toHaveAttribute("tabindex", "0");
    expect(tree().getAllByRole("treeitem").filter((t) => t.tabIndex === 0)).toEqual([forge]);
    forge.focus();
    await user.keyboard("{ArrowRight}");
    expect(forge).toHaveAttribute("aria-expanded", "true");
    expect(forge).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(within(forge).getByRole("treeitem", { name: "Notes" })).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(within(forge).getByRole("treeitem", { name: "SSRF in upload URL fetch" })).toHaveFocus();
    // Focus moves, selection doesn't: it stays on the active tab's row.
    expect(selected()).toEqual([FORGE]);
    await user.keyboard("{Enter}");
    expect(where().textContent).toBe("/e/e1/f/f2");
    expect(selected()).toEqual(["SSRF in upload URL fetch"]);
    await user.keyboard("{ArrowLeft}");
    expect(within(forge).getByRole("treeitem", { name: "Findings, 2" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(within(forge).getByRole("treeitem", { name: "Findings, 2" })).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(forge).toHaveFocus();
    expect(forge).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{End}");
    expect(await host("db01")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(await item(ENGAGEMENT)).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown} ");
    expect(where().textContent).toBe("/e/e1/h/h2");
    // Left on the engagement row folds the tree.
    await user.keyboard("{Home}{ArrowLeft}");
    expect(await item(ENGAGEMENT)).toHaveAttribute("aria-expanded", "false");
  });

  it("revealing a row scrolls it into view once, so a scroll by hand afterwards holds", async () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      const user = userEvent.setup();
      renderAt("/e/e1/f/f2");
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      expect(scroll.mock.contexts[0]).toBe(rowOf(await item("SSRF in upload URL fetch")));
      // A fold, an unfold and a re-render don't scroll again; another page does.
      const forge = await host("forge");
      await user.click(forge.querySelector(".explorer__caret")!);
      await user.click(forge.querySelector(".explorer__caret")!);
      expect(scroll).toHaveBeenCalledTimes(1);
      await user.click(rowOf(await host("db01")));
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
      expect(scroll.mock.contexts[1]).toBe(rowOf(await host("db01")));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("type-ahead moves focus to the next row starting with what's typed; selection, the tab and shortcuts stay", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/credentials");
    await host("db01");
    const root = await item(ENGAGEMENT);
    root.focus();
    await user.keyboard("w");
    expect(await host("web02")).toHaveFocus();
    // Typed together, characters make one prefix: "we" stays on web02, "wd" matches nothing.
    await user.keyboard("e");
    expect(await host("web02")).toHaveFocus();
    // After a pause, a new search starts.
    await new Promise((r) => setTimeout(r, 550));
    await user.keyboard("d");
    expect(await host("db01")).toHaveFocus();
    await new Promise((r) => setTimeout(r, 550));
    // N is Field notes elsewhere; in the tree it finds the Notes row, and no page opens.
    await user.keyboard("n");
    expect(tree().getAllByRole("treeitem", { name: "Notes" })[0]).toHaveFocus();
    expect(where().textContent).toBe("/e/e1/s/credentials");
    expect(selected()).toEqual([]);
    // Nothing starts with z: focus stays.
    await new Promise((r) => setTimeout(r, 550));
    await user.keyboard("z");
    expect(tree().getAllByRole("treeitem", { name: "Notes" })[0]).toHaveFocus();
  });

  it("⌘B toggles the column and remembers it; ⌘N adds a host even while it's closed", async () => {
    const user = userEvent.setup();
    const { container } = renderAt("/e/e1");
    await host("forge");
    await user.keyboard("{Meta>}b{/Meta}");
    expect(screen.queryByRole("complementary", { name: "Explorer" })).toBeNull();
    expect(container.querySelector(".workspace-shell__frame-body")).toHaveClass("workspace-shell__frame-body--no-explorer");
    expect(localStorage.getItem(EXPLORER_KEY)).toBe("0");
    await user.keyboard("{Meta>}n{/Meta}");
    expect(useExplorerStore.getState().addingHost).toBe(true);
    act(() => useExplorerStore.getState().setAddingHost(false));
    await user.keyboard("{Meta>}b{/Meta}");
    expect(await screen.findByRole("complementary", { name: "Explorer" })).toBeInTheDocument();
    expect(localStorage.getItem(EXPLORER_KEY)).toBe("1");
  });
});

describe("Add menu (design §1.4, §3.5 question 17)", () => {
  const plus = () => explorer().findByRole("button", { name: "Add" });
  const menu = () => within(screen.getByRole("menu", { name: "Add" }));
  const menuItem = (name: RegExp) => menu().getByRole("menuitem", { name });
  const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
    await host("forge");
    await user.click(await plus());
    return screen.getByRole("menu", { name: "Add" });
  };

  it("the header's Plus opens it: Host ⌘N, Note, Finding, Log entry L, the first item focused", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/credentials");
    expect(await plus()).toHaveAttribute("aria-haspopup", "menu");
    await openMenu(user);
    const items = menu().getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Host⌘N", "Note", "Finding", "Log entryL"]);
    expect(items[0]).toHaveAttribute("aria-keyshortcuts", "Meta+N");
    expect(items[3]).toHaveAttribute("aria-keyshortcuts", "L");
    expect(items[0]).toHaveFocus();
    expect(await plus()).toHaveAttribute("aria-expanded", "true");
  });

  it("↑↓ move through the items, wrapping; Enter picks", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/credentials");
    await openMenu(user);
    await user.keyboard("{ArrowDown}");
    expect(menuItem(/^Note/)).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(menuItem(/^Log entry/)).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(menuItem(/^Host/)).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(useExplorerStore.getState().addingHost).toBe(true);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("Esc only closes the menu, and focus goes back to the Plus", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    await openMenu(user);
    await user.keyboard("{ArrowDown}{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(await plus()).toHaveFocus();
    expect(where().textContent).toBe("/e/e1/h/h1");
    expect(useExplorerStore.getState().addingHost).toBe(false);
  });

  it("Host, picked, opens the Add host dialog", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/credentials");
    await openMenu(user);
    await user.click(menuItem(/^Host/));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    // Closing the dialog gives focus back to the Plus.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(async () => expect(await plus()).toHaveFocus());
  });

  it("Note, Finding and Log entry go on the Target host", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    await openMenu(user);
    await user.click(menuItem(/^Note/));
    expect(where().textContent).toBe("/e/e1/notes/h1");

    await openMenu(user);
    await user.click(menuItem(/^Finding/));
    expect(where().textContent).toBe("/e/e1/new-finding/h1");
    expect(screen.getByRole("tab", { name: "New finding" })).toBeInTheDocument();

    await openMenu(user);
    await user.click(menuItem(/^Log entry/));
    expect(where().textContent).toBe("/e/e1/log-entry");
    expect(useLogEntryStore.getState().hostId).toBe("h1");
  });

  it.each([
    ["Note", "/e/e1/notes"],
    ["Finding", "/e/e1/new-finding"],
    ["Log entry", "/e/e1/log-entry"],
  ])("with the engagement row selected, %s goes on the engagement, whatever the Target", async (name, to) => {
    const user = userEvent.setup();
    useTargetStore.getState().pick("e1", "h1");
    renderAt("/e/e1");
    expect(await item(ENGAGEMENT)).toHaveAttribute("aria-selected", "true");
    await openMenu(user);
    await user.click(menuItem(new RegExp(`^${name}`)));
    expect(where().textContent).toBe(to);
    if (name === "Log entry") expect(useLogEntryStore.getState().hostId).toBeNull();
  });

  it("with focus in the menu, L picks Log entry and ⌘N picks Host; other keys stay the menu's", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    await openMenu(user);
    // N is Field notes elsewhere: it doesn't open them under the menu.
    await user.keyboard("n");
    expect(useNotesStore.getState().open).toBe(false);
    expect(where().textContent).toBe("/e/e1/h/h1");
    await user.keyboard("l");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(where().textContent).toBe("/e/e1/log-entry");
    expect(useLogEntryStore.getState().hostId).toBe("h1");

    await openMenu(user);
    await user.keyboard("{Meta>}n{/Meta}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(useExplorerStore.getState().addingHost).toBe(true);
  });
});

describe("the Add host dialog gives focus back as it closes", () => {
  it("to the tree row ⌘N was pressed on", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/credentials");
    const forge = await host("forge");
    forge.focus();
    await user.keyboard("{Meta>}n{/Meta}");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(forge).toHaveFocus());
  });
});

describe("Target works both ways (design §1.3)", () => {
  const picker = (name: string) => screen.findByRole("button", { name });
  const tab = (name: string) => screen.getByRole("tab", { name });

  it("selecting a host in the Explorer sets the Target picker", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1");
    expect(await picker("Target")).toBeVisible();
    await user.click(rowOf(await host("web02")));
    expect(await picker("Target: web02")).toBeVisible();
    await user.click(rowOf(await host("db01")));
    expect(await picker("Target: db01")).toBeVisible();
    expect(selected()).toEqual([DB01]);
  });

  it("picking a host in the Target picker selects it in the Explorer and opens its page", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/s/log");
    await user.click(await picker("Target"));
    await user.click(within(screen.getByRole("listbox", { name: "Hosts" })).getByRole("option", { name: /web02/ }));
    expect(where().textContent).toBe("/e/e1/h/h2");
    expect(selected()).toEqual([WEB02]);
    expect(await picker("Target: web02")).toBeVisible();
  });

  it("the menu lists each host's name with its IP", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1");
    await user.click(await picker("Target"));
    const options = within(screen.getByRole("listbox", { name: "Hosts" })).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["forge10.10.11.42", "web0210.10.11.51", "db0110.10.11.60"]);
  });

  it("on a page with no host the picker keeps the last host picked, while the Explorer selects that page's row", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    expect(await picker("Target: forge")).toBeVisible();
    const forge = await host("forge");
    await user.click(forge.querySelector(".explorer__caret")!);
    await user.click(rowOf(within(forge).getByRole("treeitem", { name: "SSRF in upload URL fetch" })));
    expect(where().textContent).toBe("/e/e1/f/f2");
    expect(selected()).toEqual(["SSRF in upload URL fetch"]);
    await user.click(rowOf(tree().getAllByRole("treeitem", { name: "Notes" })[0]!));
    expect(where().textContent).toBe("/e/e1/notes");
    expect(screen.getByRole("button", { name: "Target: forge" })).toBeVisible();
    expect(selected()).toEqual(["Notes"]);
  });

  it("switching tabs moves Target to the host in view, a tab with no host leaves it, and the Explorer follows the tab", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h1");
    await user.click(rowOf(await host("web02")));
    const forge = await host("forge");
    await user.click(forge.querySelector(".explorer__caret")!);
    await user.click(rowOf(within(forge).getByRole("treeitem", { name: "Sudo rule allows script edit" })));
    await user.click(rowOf(within(forge).getByRole("treeitem", { name: "Notes" })));
    expect(await picker("Target: forge")).toBeVisible();

    await user.click(tab("web02"));
    expect(where().textContent).toBe("/e/e1/h/h2");
    expect(await picker("Target: web02")).toBeVisible();
    expect(selected()).toEqual([WEB02]);

    await user.click(tab("Sudo rule allows script edit"));
    expect(where().textContent).toBe("/e/e1/f/f1");
    expect(screen.getByRole("button", { name: "Target: web02" })).toBeVisible();
    expect(selected()).toEqual(["Sudo rule allows script edit"]);

    // A host's notes are about that host, so its tab makes it Target as the host's page does.
    await user.click(tab("Notes: forge"));
    expect(where().textContent).toBe("/e/e1/notes/h1");
    expect(await picker("Target: forge")).toBeVisible();
    expect(selected()).toEqual(["Notes"]);
  });

  it("picking the host that already is Target, from a page with no host, opens its page from the keyboard", async () => {
    const user = userEvent.setup();
    renderAt("/e/e1/h/h3");
    await user.click(rowOf(tree().getAllByRole("treeitem", { name: "Log" })[0]!));
    const trigger = await picker("Target: db01");
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(within(screen.getByRole("listbox", { name: "Hosts" })).getByRole("option", { name: /db01/ })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(where().textContent).toBe("/e/e1/h/h3");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("each engagement keeps its own Target", async () => {
    useTargetStore.getState().pick("e2", "h9");
    const user = userEvent.setup();
    renderAt("/e/e1");
    await user.click(rowOf(await host("forge")));
    expect(useTargetStore.getState().byEngagement).toEqual({ e1: "h1", e2: "h9" });
  });
});
