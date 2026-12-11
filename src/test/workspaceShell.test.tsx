import { readFileSync } from "node:fs";
import { ListMagnifyingGlass, TreeView, type Icon } from "@phosphor-icons/react";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceShell } from "../features/workspace/WorkspaceShell/WorkspaceShell";
import { useTargetStore } from "../features/workspace/useTargetStore";
import { useExplorerStore } from "../features/workspace/useExplorerStore";
import { usePaletteStore } from "../features/palette/usePaletteStore";
import { useSettingsOverlay } from "../features/settings/settingsOverlay";
import { api } from "../lib/api";
import { readWorkspaceShell } from "../lib/shell";
import type { Engagement } from "../types/engagement";
import type { Host } from "../types/host";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const engagement = (id: string, name: string, status: Engagement["status"] = "active") =>
  ({ id, name, status, kind: "lab" }) as Engagement;
const host = (id: string, name: string, ip: string) => ({ id, name, ip, engagementId: "e1" }) as Host;

/** Shows the route in view, so a test can see where a click went. */
function Where() {
  const { pathname } = useLocation();
  return <p data-testid="where">{pathname}</p>;
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<WorkspaceShell />}>
            <Route index element={<Where />} />
            <Route path="e/:id" element={<Where />} />
            <Route path="e/:id/s/:section" element={<Where />} />
            <Route path="e/:id/h/:hostId" element={<Where />} />
            <Route path="e/:id/notes/:hostId?" element={<Where />} />
            <Route path="e/:id/:page" element={<Where />} />
            <Route path="settings" element={<Where />} />
            <Route path="manual" element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  m.engagementsList.mockResolvedValue([engagement("e1", "OSCP exam sim 2"), engagement("e2", "Lab B"), engagement("e3", "Old", "archived")]);
  m.engagementGet.mockImplementation(async (id: string) => engagement(id, id === "e1" ? "OSCP exam sim 2" : "Lab B"));
  m.hostsList.mockResolvedValue([host("h1", "forge", "10.10.11.42"), host("h2", "web01", "10.10.11.43")]);
});

afterEach(() => {
  useTargetStore.getState().reset();
  usePaletteStore.getState().close();
  useSettingsOverlay.getState().close();
  delete window.__RAVEN_OS__;
});

describe("the startup switch", () => {
  it("VITE_RAVEN_WORKSPACE=1 turns the workspace shell on; otherwise the engagement shell renders", () => {
    expect(readWorkspaceShell({ VITE_RAVEN_WORKSPACE: "1", MODE: "development" }, "")).toBe(true);
    expect(readWorkspaceShell({ MODE: "development" }, "")).toBe(false);
    expect(readWorkspaceShell({ VITE_RAVEN_WORKSPACE: "0", MODE: "development" }, "")).toBe(false);
  });

  it("?workspace turns it on in audit mode only", () => {
    expect(readWorkspaceShell({ MODE: "audit" }, "?workspace")).toBe(true);
    expect(readWorkspaceShell({ MODE: "audit" }, "")).toBe(false);
    expect(readWorkspaceShell({ MODE: "development" }, "?workspace")).toBe(false);
  });

  it("tauri:overhaul sets it; plain tauri dev doesn't", () => {
    const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts as Record<string, string>;
    expect(scripts["tauri:overhaul"]).toMatch(/\bVITE_RAVEN_WORKSPACE=1\b/);
    expect(scripts.dev).not.toMatch(/VITE_RAVEN_WORKSPACE/);
    expect(readFileSync("src-tauri/tauri.conf.json", "utf8")).not.toMatch(/VITE_RAVEN_WORKSPACE/);
  });
});

describe("workspace shell", () => {
  it("inside an engagement: chrome bar over the rail and the frame, with the Explorer, editor, terminal and status bar slots", async () => {
    const { container } = renderAt("/e/e1");
    const bar = container.querySelector(".chrome-bar")!;
    expect(bar).toHaveAttribute("data-tauri-drag-region");
    expect(bar.querySelector(".chrome-bar__controls")).toHaveAttribute("data-tauri-drag-region");
    for (const slot of ["rail", "explorer", "editor-tabs", "terminal", "status-bar"]) {
      expect(container.querySelector(`[data-slot="${slot}"]`), slot).not.toBeNull();
    }
    const frame = container.querySelector(".workspace-shell__frame")!;
    expect(frame).toContainElement(screen.getByTestId("where"));
    // The status bar is the window's bottom row, under the frame (design §1.1, §1.5).
    const status = container.querySelector('[data-slot="status-bar"]')!;
    expect(frame).not.toContainElement(status as HTMLElement);
    expect(status.parentElement).toHaveClass("workspace-shell");
    expect(container.querySelector(".workspace-shell")).toHaveClass("workspace-shell--status");
    expect(await screen.findByRole("button", { name: "Engagement: OSCP exam sim 2" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Target" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Build report" })).toBeVisible();
  });

  it("at home (design §4.1): the chrome bar has only search, and the page sits in the frame beside the rail", () => {
    const { container } = renderAt("/");
    expect(screen.getByRole("main", { name: "Engagements" })).toHaveClass("workspace-shell__frame");
    expect(screen.getByRole("main", { name: "Engagements" })).toContainElement(screen.getByTestId("where"));
    expect([...container.querySelectorAll("[data-slot]")].map((el) => el.getAttribute("data-slot"))).toEqual(["rail"]);
    expect(container.querySelector(".workspace-shell")).toHaveClass("workspace-shell--framed");
    expect(container.querySelector(".workspace-shell")).not.toHaveClass("workspace-shell--status");
    expect(screen.getByRole("button", { name: "Search commands, cards, this engagement, the Manual" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Engagement(:|$)/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Target/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Build report" })).toBeNull();
  });

  it("elsewhere outside an engagement (the full-page Manual) the page fills the window, with no rail or frame", () => {
    const { container } = renderAt("/manual");
    expect(container.querySelector(".workspace-shell__frame")).toBeNull();
    expect(container.querySelector("[data-slot]")).toBeNull();
  });

  it("on Linux the chrome bar has no controls track", () => {
    window.__RAVEN_OS__ = "linux";
    const { container } = renderAt("/e/e1");
    const bar = container.querySelector(".chrome-bar")!;
    expect(bar).toHaveClass("chrome-bar--below-native");
    expect(bar.querySelector(".chrome-bar__controls")).toBeNull();
  });

  it("search opens the ⌘K palette", async () => {
    renderAt("/e/e1");
    const search = screen.getByRole("button", { name: "Search commands, cards, this engagement, the Manual" });
    expect(search).toHaveAttribute("aria-keyshortcuts", "Meta+K");
    await userEvent.click(search);
    expect(usePaletteStore.getState().isOpen).toBe(true);
  });

  it("Build report opens the Report section", async () => {
    renderAt("/e/e1/h/h1");
    await userEvent.click(screen.getByRole("button", { name: "Build report" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1/s/report");
  });

  it("the Engagement picker lists active engagements and opens the one picked", async () => {
    renderAt("/e/e1");
    await userEvent.click(await screen.findByRole("button", { name: "Engagement: OSCP exam sim 2" }));
    const list = screen.getByRole("listbox", { name: "Engagements" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["OSCP exam sim 2", "Lab B"]);
    await userEvent.click(within(list).getByRole("option", { name: "Lab B" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e2");
  });

  it("Target is the host in view, and stays on it on a page with no host", async () => {
    renderAt("/e/e1/h/h1");
    expect(await screen.findByRole("button", { name: "Target: forge" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Build report" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1/s/report");
    expect(screen.getByRole("button", { name: "Target: forge" })).toBeVisible();
  });

  it("picking a host in Target opens its page", async () => {
    renderAt("/e/e1");
    await userEvent.click(await screen.findByRole("button", { name: "Target" }));
    await userEvent.click(within(screen.getByRole("listbox", { name: "Hosts" })).getByRole("option", { name: /web01/ }));
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1/h/h2");
    expect(await screen.findByRole("button", { name: "Target: web01" })).toBeVisible();
  });

  it("a long host name shows short in the Target button, its tab and the Explorer, and in full in the Target list", async () => {
    const long = "web-portal-dmz-frontend-01.dmz.acme.corp";
    m.hostsList.mockResolvedValue([host("h1", "forge", "10.10.11.42"), host("h3", long, "10.10.20.15")]);
    renderAt("/e/e1/h/h3");
    const button = await screen.findByRole("button", { name: "Target: web-portal-dmz-frontend-01" });
    expect(button).toHaveTextContent("web-portal-dmz-frontend-01");
    expect(button).not.toHaveTextContent(long);
    expect(screen.getByRole("tab", { name: "web-portal-dmz-frontend-01" })).toBeVisible();
    const explorer = screen.getByRole("complementary", { name: "Explorer" });
    const row = await within(explorer).findByRole("treeitem", { name: /^web-portal-dmz-frontend-01, 10\.10\.20\.15/ });
    expect(row).toHaveTextContent("web-portal-dmz-frontend-01");
    expect(row).not.toHaveTextContent(long);
    // The row's tooltip carries the full name.
    expect(row.querySelector(".explorer__row")).toHaveAttribute("title", long);
    expect(screen.queryByText(long)).toBeNull();
    await userEvent.click(button);
    expect(within(screen.getByRole("listbox", { name: "Hosts" })).getByRole("option", { name: new RegExp(long.replace(/\./g, "\\.")) })).toBeVisible();
  });

  it("the Target button's tooltip gives the host's full name; with no Target it says what the button does (design §6.5)", async () => {
    const long = "web-portal-dmz-frontend-01.dmz.acme.corp";
    m.hostsList.mockResolvedValue([host("h1", "forge", "10.10.11.42"), host("h3", long, "10.10.20.15"), host("h4", "", "10.10.20.16")]);
    const { unmount } = renderAt("/e/e1/h/h3");
    expect(await screen.findByRole("button", { name: "Target: web-portal-dmz-frontend-01" })).toHaveAttribute("title", long);
    unmount();
    useTargetStore.getState().reset();
    // A host with no name is labelled by its IP, in the button and its tooltip alike.
    const second = renderAt("/e/e1/h/h4");
    expect(await screen.findByRole("button", { name: "Target: 10.10.20.16" })).toHaveAttribute("title", "10.10.20.16");
    second.unmount();
    useTargetStore.getState().reset();
    renderAt("/e/e1");
    expect(await screen.findByRole("button", { name: "Target" })).toHaveAttribute("title", "Pick the target host");
  });

  it("the Engagement button's tooltip gives the engagement's full name; with none open it says what the button does (design §6.5)", async () => {
    const long = "Acme Corp external and internal network penetration test, Q4 retest";
    m.engagementGet.mockImplementation(async (id: string) => engagement(id, long));
    const { unmount } = renderAt("/e/e1");
    expect(await screen.findByRole("button", { name: `Engagement: ${long}` })).toHaveAttribute("title", long);
    unmount();
    // An engagement that doesn't load leaves the button with no name, and the tooltip names the action.
    m.engagementGet.mockRejectedValue(new Error("not found"));
    renderAt("/e/e9");
    expect(await screen.findByRole("button", { name: "Engagement" })).toHaveAttribute("title", "Switch engagement");
  });

  it("the Target list keeps the short name whole, the rest of the FQDN after it, the full name as the tooltip (design §6.5)", async () => {
    const long = "web-portal-dmz-frontend-01.dmz.acme.corp";
    m.hostsList.mockResolvedValue([host("h1", "forge", "10.10.11.42"), host("h3", long, "10.10.20.15")]);
    renderAt("/e/e1/h/h3");
    await userEvent.click(await screen.findByRole("button", { name: "Target: web-portal-dmz-frontend-01" }));
    const row = within(screen.getByRole("listbox", { name: "Hosts" })).getByRole("option", { name: /^web-portal/ });
    expect(row).toHaveAttribute("title", long);
    expect(row.querySelector(".chip-picker__short")).toHaveTextContent(/^web-portal-dmz-frontend-01$/);
    expect(row.querySelector(".chip-picker__tail")).toHaveTextContent(/^\.dmz\.acme\.corp$/);
    expect(row).toHaveTextContent("10.10.20.15");
    // A single-label name has no tail.
    const forge = within(screen.getByRole("listbox", { name: "Hosts" })).getByRole("option", { name: /^forge/ });
    expect(forge.querySelector(".chip-picker__tail")).toBeNull();
    expect(forge).toHaveAttribute("title", "forge");
  });

  it("the current Target keeps its check while the highlight moves (design §6.5)", async () => {
    renderAt("/e/e1/h/h1");
    await userEvent.click(await screen.findByRole("button", { name: "Target: forge" }));
    const list = screen.getByRole("listbox", { name: "Hosts" });
    const forge = within(list).getByRole("option", { name: /^forge/ });
    expect(forge).toHaveAttribute("aria-selected", "true");
    expect(forge).toHaveAttribute("aria-current", "true");
    expect(forge.querySelector(".chip-picker__check svg")).not.toBeNull();
    await userEvent.keyboard("{ArrowDown}");
    const web01 = within(list).getByRole("option", { name: /^web01/ });
    expect(web01).toHaveAttribute("aria-selected", "true");
    expect(web01).not.toHaveAttribute("aria-current");
    expect(web01.querySelector(".chip-picker__check svg")).toBeNull();
    expect(forge).toHaveAttribute("aria-selected", "false");
    expect(forge).toHaveAttribute("aria-current", "true");
    expect(forge.querySelector(".chip-picker__check svg")).not.toBeNull();
  });
});

describe("the rail (design §1.2)", () => {
  const rail = () => screen.getByRole("navigation", { name: "Workspace" });
  const where = () => screen.getByTestId("where").textContent;

  it("draws Explorer as a tree and Findings as a searched list, 16px (design §1.2)", () => {
    renderAt("/e/e1");
    const drawn = (label: string) => within(rail()).getByRole("button", { name: label }).querySelector("svg")!;
    const phosphor = (icon: Icon) => {
      const { container, unmount } = render(createElement(icon, { size: 16 }));
      const html = container.querySelector("svg")!.innerHTML;
      unmount();
      return html;
    };
    for (const [label, icon] of [["Explorer", TreeView], ["Findings", ListMagnifyingGlass]] as const) {
      expect(drawn(label).innerHTML, label).toBe(phosphor(icon));
      expect(drawn(label), label).toHaveAttribute("width", "16");
    }
  });

  it("lists the views in order, then the app group, each named with its key", () => {
    renderAt("/e/e1");
    const names = within(rail()).getAllByRole("button").map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-keyshortcuts")]);
    expect(names).toEqual([
      ["Explorer", "Meta+B"],
      ["Terminals", "Control+`"],
      ["Board", "1"],
      ["Log", "2"],
      ["Credentials", "3"],
      ["Findings", "4"],
      ["Network", "5"],
      ["Engagement checklist", "6"],
      ["Field notes", "N"],
      ["Arsenal", "A"],
      ["Payloads", "P"],
      ["Manual", "M"],
      ["Shortcuts", "?"],
      ["Lock", "Meta+L"],
      ["Settings", "Meta+,"],
    ]);
    expect(within(rail()).getByRole("link", { name: "Raven home" })).toHaveAttribute("href", "/");
  });

  it("the tooltip shows the name then the key", async () => {
    renderAt("/e/e1");
    await userEvent.hover(within(rail()).getByRole("button", { name: "Credentials" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Credentials3$/);
  });

  it("marks the current view from the route, and the mark follows a click", async () => {
    renderAt("/e/e1");
    const current = () => within(rail()).getByRole("button", { current: "page" }).getAttribute("aria-label");
    expect(current()).toBe("Board");
    await userEvent.click(within(rail()).getByRole("button", { name: "Network" }));
    expect(where()).toBe("/e/e1/s/network");
    expect(current()).toBe("Network");
    expect(rail().querySelector('[data-current="true"]')).toHaveAttribute("data-rail-slot", "network");
  });

  it("sections, notes and the reference pages open from the rail", async () => {
    renderAt("/e/e1/h/h1");
    expect(within(rail()).getByRole("button", { current: "page" })).toHaveAccessibleName("Explorer");
    await userEvent.click(within(rail()).getByRole("button", { name: "Field notes" }));
    expect(where()).toBe("/e/e1/notes/h1");
    for (const page of ["Arsenal", "Payloads", "Manual"]) {
      await userEvent.click(within(rail()).getByRole("button", { name: page }));
      expect(where()).toBe(`/e/e1/${page.toLowerCase()}`);
    }
    await userEvent.click(within(rail()).getByRole("button", { name: "Engagement checklist" }));
    expect(where()).toBe("/e/e1/s/checklist");
  });

  it("Explorer toggles the Explorer, as ⌘B does", async () => {
    const before = useExplorerStore.getState().open;
    renderAt("/e/e1");
    const button = within(rail()).getByRole("button", { name: "Explorer" });
    expect(button).toHaveAttribute("aria-expanded", String(before));
    await userEvent.click(button);
    expect(useExplorerStore.getState().open).toBe(!before);
    expect(button).toHaveAttribute("aria-expanded", String(!before));
    await userEvent.click(button);
  });

  it("Settings opens Settings over the window, which stays where it was (design §6.1)", async () => {
    renderAt("/e/e1");
    await userEvent.click(within(rail()).getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(where()).toBe("/e/e1");
  });

  it("⌘, opens Settings unless something else took it", async () => {
    renderAt("/e/e1");
    await userEvent.keyboard("{Meta>},{/Meta}");
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(where()).toBe("/e/e1");
  });

  it("? opens the Shortcuts list", async () => {
    renderAt("/e/e1");
    await userEvent.keyboard("?");
    expect(await screen.findByRole("region", { name: "Everywhere" })).toBeVisible();
  });

  it("? lists Everywhere in two columns, ⌘W ending the first and ⌘K starting the second (design §6.6)", async () => {
    renderAt("/e/e1");
    await userEvent.keyboard("?");
    const lists = within(await screen.findByRole("region", { name: "Everywhere" })).getAllByRole("list");
    const labels = lists.map((l) => within(l).getAllByRole("listitem").map((li) => li.lastChild?.textContent));
    expect(labels.map((c) => [c[0], c.at(-1)])).toEqual([["sections", "close tab"], ["search", "shortcuts"]]);
  });
});

describe("the rail at home (design §4.1)", () => {
  const rail = () => screen.getByRole("navigation", { name: "Workspace" });
  const where = () => screen.getByTestId("where").textContent;
  const ENGAGEMENT_ITEMS = [
    "Explorer", "Terminals", "Board", "Log", "Credentials", "Findings", "Network", "Engagement checklist", "Field notes",
    "Arsenal", "Payloads", "Manual",
  ];

  it("disables every view, Arsenal, Payloads and Manual included, with no current view; the app group stays live", () => {
    renderAt("/");
    const buttons = within(rail()).getAllByRole("button");
    expect(buttons.map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-disabled")])).toEqual([
      ...ENGAGEMENT_ITEMS.map((item) => [`${item}: open an engagement first`, "true"]),
      ["Shortcuts", null],
      ["Lock", null],
      ["Settings", null],
    ]);
    for (const b of buttons.slice(0, ENGAGEMENT_ITEMS.length)) expect(b).not.toHaveAttribute("aria-keyshortcuts");
    expect(within(rail()).queryByRole("button", { current: "page" })).toBeNull();
    expect(rail().querySelector(".rail__marker")).toBeNull();
    expect(within(rail()).getByRole("link", { name: "Raven home" })).toHaveAttribute("href", "/");
  });

  it("a disabled item's tooltip says why, and a click does nothing", async () => {
    renderAt("/");
    const board = within(rail()).getByRole("button", { name: "Board: open an engagement first" });
    await userEvent.hover(board);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Board: open an engagement first$/);
    await userEvent.click(board);
    await userEvent.click(within(rail()).getByRole("button", { name: "Field notes: open an engagement first" }));
    expect(where()).toBe("/");
  });

  it("Explorer and Terminals do nothing at home", async () => {
    const explorer = useExplorerStore.getState().open;
    renderAt("/");
    await userEvent.click(within(rail()).getByRole("button", { name: "Explorer: open an engagement first" }));
    expect(useExplorerStore.getState().open).toBe(explorer);
  });

  it("the number keys and A, P and M do nothing", async () => {
    renderAt("/");
    for (const key of ["1", "6", "a", "p", "m"]) await userEvent.keyboard(key);
    expect(where()).toBe("/");
  });

  it("Arsenal, Payloads and Manual don't open from the rail", async () => {
    renderAt("/");
    for (const page of ["Arsenal", "Payloads", "Manual"]) {
      await userEvent.click(within(rail()).getByRole("button", { name: `${page}: open an engagement first` }));
    }
    expect(where()).toBe("/");
  });

  it("? lists only the keys that work here, with ⌘N as New engagement (design §4.8)", async () => {
    renderAt("/");
    await userEvent.keyboard("?");
    const everywhere = await screen.findByRole("region", { name: "Everywhere" });
    const text = everywhere.textContent ?? "";
    for (const label of ["new engagement", "search", "lock", "lock and clear", "settings"]) expect(text).toContain(label);
    for (const label of ["add host", "Explorer", "terminal", "sections", "Report", "Field notes", "log entry", "Arsenal", "Payloads", "Manual", "close tab"]) {
      expect(text).not.toContain(label);
    }
  });

  it("inside an engagement ? still lists ⌘N as add host and the views' keys", async () => {
    renderAt("/e/e1");
    await userEvent.keyboard("?");
    const text = (await screen.findByRole("region", { name: "Everywhere" })).textContent ?? "";
    for (const label of ["add host", "Explorer", "sections", "Arsenal"]) expect(text).toContain(label);
    expect(text).not.toContain("new engagement");
  });

  it("Settings and ⌘, open Settings from here (design §4.8)", async () => {
    renderAt("/");
    await userEvent.keyboard("{Meta>},{/Meta}");
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(where()).toBe("/");
  });
});
