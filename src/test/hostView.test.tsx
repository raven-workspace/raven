import { readFileSync } from "node:fs";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { useLogEntryStore } from "../features/capture/useLogEntryStore";
import { HostView } from "../features/hosts/HostView/HostView";
import { usePageShortcutsStore } from "../ui/pageShortcuts";
import { api } from "../lib/api";
import { makeQueryClient } from "../lib/queryClient";
import type { Engagement } from "../types/engagement";
import type { Host } from "../types/host";
import type { LogEntry } from "../types/log";
import type { Service } from "../types/service";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const E1: Engagement = {
  id: "e1", name: "Lab A", kind: "lab", client: null, subLabel: null, scopeCidrs: ["10.10.10.0/24"],
  domain: null, startsAt: null, endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active",
  createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const H1: Host = {
  id: "h1", engagementId: "e1", name: "dc01", ip: "10.10.10.5", os: "windows", boardColumn: "vulnerability-detection",
  boardManual: false, dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: "user", createdAt: 1, updatedAt: 1,
};
const svc = (id: string, port: number, over: Partial<Service> = {}): Service => ({
  id, hostId: "h1", port, protocol: "tcp", state: "open", nmapService: null, nmapVersion: null,
  confirmedProduct: null, confirmedVersion: null, confirmedEntryId: null, verdict: null, createdAt: 1, updatedAt: 1, ...over,
});
const T = new Date(2026, 10, 4, 9, 5).getTime();
const entry = (id: string, title: string, at: number, hostIds: string[]): LogEntry => ({
  id, engagementId: "e1", kind: "note", title, titleEdited: false, ranOn: null, hostIds, observations: null,
  returnedNothing: false, private: false, content: { kind: "note", text: "body" }, at, createdAt: at, updatedAt: at,
});

function Arrived() {
  const l = useLocation();
  return <span data-testid="arrived">{`${l.pathname} ${JSON.stringify(l.state)}`}</span>;
}
function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
function mount() {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={["/e/e1/h/h1"]}>
        <App />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  useLogEntryStore.getState().reset();
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
  m.engagementsList.mockResolvedValue([E1]);
  m.engagementGet.mockResolvedValue(E1);
  m.engagementsProgress.mockResolvedValue({});
  m.hostsList.mockResolvedValue([H1]);
  m.servicesList.mockResolvedValue([
    svc("s1", 80, { nmapService: "http", nmapVersion: "Apache 2.4", confirmedProduct: "nginx", confirmedVersion: "1.18" }),
    svc("s2", 445, { nmapService: "microsoft-ds?" }),
    svc("s3", 22, { nmapService: "ssh", nmapVersion: "OpenSSH 8.2" }),
  ]);
  m.logList.mockResolvedValue([
    entry("n", "newer on dc01", T + 60_000, ["h1"]),
    entry("o", "older on dc01", T, ["h1"]),
    entry("x", "other host", T + 1000, ["h2"]),
  ]);
  m.hostDelete.mockResolvedValue(null);
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.tunnelsList.mockResolvedValue([]);
  m.credentialsList.mockResolvedValue([]);
  m.usernamesList.mockResolvedValue([]);
  m.accessGrantsList.mockResolvedValue([]);
  m.credAttemptsList.mockResolvedValue([]);
  m.notesList.mockResolvedValue([]);
  m.notesGet.mockImplementation(async (_e, hostId) => ({ ownerId: hostId ?? "e1", engagementId: "e1", hostId, body: "", private: false, updatedAt: 0 }));
});

async function openLog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("tab", { name: "Log" }));
  await screen.findByText("older on dc01");
}

describe("host view", () => {
  it("a host tab shows its name and ⌥ key in a tooltip on keyboard focus, not a title (RAV-22)", async () => {
    mount();
    const log = await screen.findByRole("tab", { name: "Log" });
    expect(log).not.toHaveAttribute("title");
    act(() => log.focus());
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent(/^Log/);
    expect(within(tip).getByText("⌥2")).toHaveClass("tooltip__key");
  });

  it("has exactly the tabs Next, Log and Findings, Next first and selected", async () => {
    mount();
    await screen.findByRole("tab", { name: "Next" });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Next", "Log", "Findings"]);
    expect(screen.getByRole("tab", { name: "Next" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "Story" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Credentials" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Checklist" })).not.toBeInTheDocument();
  });

  it("⌥2 selects Log, ⌥3 Findings and ⌥1 Next", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("tab", { name: "Next" });
    await user.keyboard("{Alt>}2{/Alt}");
    expect(screen.getByRole("tab", { name: "Log" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("older on dc01")).toBeInTheDocument();
    await user.keyboard("{Alt>}3{/Alt}");
    expect(screen.getByRole("tab", { name: "Findings" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Alt>}1{/Alt}");
    expect(screen.getByRole("tab", { name: "Next" })).toHaveAttribute("aria-selected", "true");
  });

  it("⌥2 does nothing while typing in a field outside a dialog", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("tab", { name: "Next" });
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      field.focus();
      await user.keyboard("{Alt>}2{/Alt}");
      expect(screen.getByRole("tab", { name: "Next" })).toHaveAttribute("aria-selected", "true");
    } finally {
      field.remove();
    }
  });

  it("⌥2 does nothing while a dialog is open", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("tab", { name: "Next" });
    await user.keyboard("l");
    const dialog = await screen.findByRole("dialog", { name: "Add to log" });
    await user.keyboard("{Alt>}2{/Alt}");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Next", hidden: true })).toHaveAttribute("aria-selected", "true");
  });

  it("has no Now panel", async () => {
    mount();
    await screen.findByRole("region", { name: "Facts" });
    expect(screen.queryByText("Now")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Now" })).not.toBeInTheDocument();
  });

  it("the page is a host container: Facts beside the work column from 760px, stacked below", async () => {
    mount();
    const facts = await screen.findByRole("region", { name: "Facts" });
    const root = screen.getByRole("region", { name: "Host" }).parentElement!;
    expect(root).toHaveClass("host-view");
    const scss = readFileSync("src/features/hosts/HostView/HostView.scss", "utf8");
    expect(scss).toMatch(/\.host-view \{\s*container-type: inline-size;\s*container-name: host;/);
    // Header, then the work area: no hint row (the shortcuts live behind the header's ?).
    expect(scss).toMatch(/\.host-view \{[^}]*grid-template-rows: auto minmax\(0, 1fr\);/);
    const body = facts.parentElement!.parentElement!;
    expect(body).toHaveClass("host-view__body");
    expect(scss).toMatch(/@container host \(min-width: 760px\) \{\s*\.host-view__body \{\s*grid-template-columns: minmax\(16rem, 1fr\) minmax\(0, 1\.4fr\);/);
    expect(body).toContainElement(screen.getByRole("tablist"));
  });

  it("header shows ip os access and stage", async () => {
    mount();
    const header = within(await screen.findByRole("region", { name: "Host" }));
    expect(header.getByText("dc01")).toBeInTheDocument();
    expect(header.getByText("10.10.10.5")).toHaveClass("host-header__ip");
    expect(header.getByText("Windows")).toBeInTheDocument();
    expect(header.getByText("user")).toHaveAttribute("data-variant", "accent");
    expect(header.getByText("Vulnerability detection")).toBeInTheDocument();
  });

  it("host header has no Delete button", async () => {
    mount();
    const header = within(await screen.findByRole("region", { name: "Host" }));
    expect(header.queryByRole("button", { name: /^Delete/ })).not.toBeInTheDocument();
  });

  it("Tab reaches Delete host in the edit dialog; Enter opens the confirm; Esc closes only the confirm", async () => {
    const user = userEvent.setup();
    mount();
    const header = within(await screen.findByRole("region", { name: "Host" }));
    await user.click(header.getByRole("button", { name: "Edit host" }));
    const edit = await screen.findByRole("dialog", { name: "Edit host" });
    const del = within(edit).getByRole("button", { name: "Delete host" });
    for (let i = 0; i < 40 && document.activeElement !== del; i++) await user.tab();
    expect(del).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Delete dc01?" })).toBeInTheDocument();
    expect(m.hostDelete).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete dc01?" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Edit host" })).toBeInTheDocument();
  });

  it("header shows the Windows brand icon beside the OS name", async () => {
    mount();
    const header = await screen.findByRole("region", { name: "Host" });
    expect(header.querySelector('img[data-brand="windows"]')).not.toBeNull();
  });

  it("a 255-character host name truncates and keeps its title", async () => {
    const long = "h".repeat(255);
    m.hostsList.mockResolvedValue([{ ...H1, name: long }]);
    mount();
    const title = within(await screen.findByRole("region", { name: "Host" })).getByRole("heading", { level: 1 });
    expect(title).toHaveAttribute("title", long);
    expect(title).toHaveClass("host-header__name");
  });

  it("host delete confirm says what goes with it and what stays", async () => {
    const user = userEvent.setup();
    mount();
    const header = within(await screen.findByRole("region", { name: "Host" }));
    await user.click(header.getByRole("button", { name: "Edit host" }));
    await user.click(await screen.findByRole("button", { name: "Delete host" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete dc01?" });
    expect(confirm).toHaveAccessibleDescription(
      "Its services, checklist items, credential test results, access grants on it, finding links, field notes, " +
        "ruled-out items, tunnels through it and hops to or from it go with it; " +
        "log entries, credentials and findings stay but lose this host.",
    );
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(m.hostDelete).not.toHaveBeenCalled();
  });

  it("host delete confirm names notes, ruled-out items, tunnels and hops", async () => {
    const user = userEvent.setup();
    mount();
    const header = within(await screen.findByRole("region", { name: "Host" }));
    await user.click(header.getByRole("button", { name: "Edit host" }));
    await user.click(await screen.findByRole("button", { name: "Delete host" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete dc01?" });
    const text = confirm.getAttribute("aria-describedby") ? document.getElementById(confirm.getAttribute("aria-describedby")!)!.textContent! : "";
    for (const part of ["field notes", "ruled-out items", "tunnels", "hops"]) expect(text).toContain(part);
  });

  it("log tab lists host entries oldest first", async () => {
    const user = userEvent.setup();
    mount();
    await openLog(user);
    const items = screen.getAllByRole("listitem").filter((li) => li.textContent?.includes("on dc01"));
    expect(items.map((li) => within(li).getAllByRole("button")[0]!.textContent)).toEqual([
      expect.stringContaining("older on dc01"),
      expect.stringContaining("newer on dc01"),
    ]);
    expect(screen.queryByText("other host")).not.toBeInTheDocument();
  });

  it("log tab groups entries under a heading per day", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([
      entry("o", "older on dc01", T, ["h1"]),
      entry("d", "next day on dc01", T + 86_400_000, ["h1"]),
    ]);
    mount();
    await openLog(user);
    const days = await screen.findAllByRole("heading", { level: 3 });
    expect(days).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: days[0]!.textContent! })).getByText("older on dc01")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: days[1]!.textContent! })).getByText("next day on dc01")).toBeInTheDocument();
  });

  it("log order flips to newest first", async () => {
    const user = userEvent.setup();
    mount();
    await openLog(user);
    await user.click(screen.getByRole("button", { name: "Oldest first" }));
    const items = screen.getAllByRole("listitem").filter((li) => li.textContent?.includes("on dc01"));
    expect(items.map((li) => within(li).getAllByRole("button")[0]!.textContent)).toEqual([
      expect.stringContaining("newer on dc01"),
      expect.stringContaining("older on dc01"),
    ]);
  });

  it("capture from host view preselects the host", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("tab", { name: "Next" });
    await user.keyboard("l");
    const dialog = await screen.findByRole("dialog", { name: "Add to log" });
    expect(within(within(dialog).getByRole("group", { name: "Hosts" })).getByText("dc01")).toBeInTheDocument();
  });

  it("esc goes back to board", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("tab", { name: "Next" });
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("where")).toHaveTextContent(/^\/e\/e1$/);
  });
});

/** The host page alone, laid out for one shell or the other (the shell decides it; the page does not). */
function mountHostView(workspace: boolean) {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={["/e/e1/h/h1"]}>
        <HostView engagementId="e1" hostId="h1" workspace={workspace} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("host view in the workspace shell (design §2.2)", () => {
  // The editor's host page at the 1100px window: about 722px wide inside its padding (Spec 1 §1.7).
  const narrow = () => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 722 } as DOMRect);
  afterEach(() => vi.restoreAllMocks());

  it("keeps Facts beside the work column below 760px, where the engagement shell stacks them", async () => {
    narrow();
    const { unmount } = mountHostView(false);
    await screen.findByRole("region", { name: "Facts" });
    expect(document.querySelector(".host-view")).toHaveAttribute("data-host-layout", "stacked");
    unmount();
    narrow();
    mountHostView(true);
    await screen.findByRole("region", { name: "Facts" });
    const root = document.querySelector(".host-view")!;
    expect(root).toHaveAttribute("data-host-layout", "columns");
    expect(root).toHaveClass("host-view--workspace");
    const scss = readFileSync("src/features/hosts/HostView/HostView.scss", "utf8");
    expect(scss).toMatch(/\.host-view--workspace \{\s*\.host-view__body \{\s*grid-template-columns: minmax\(16rem, 1fr\) 1px minmax\(0, 1\.4fr\);/);
  });

  it("puts the header on one row; the engagement shell keeps two", async () => {
    const { unmount } = mountHostView(false);
    expect(await screen.findByRole("region", { name: "Host" })).not.toHaveClass("host-header--inline");
    unmount();
    mountHostView(true);
    const header = await screen.findByRole("region", { name: "Host" });
    expect(header).toHaveClass("host-header--inline");
    expect(within(header).getByText("10.10.10.5")).toHaveClass("host-header__ip");
    expect(within(header).getByText("user")).toHaveAttribute("data-variant", "accent");
  });

  it("groups the facts as the workspace shell spaces them", async () => {
    mountHostView(true);
    expect(await screen.findByRole("region", { name: "Facts" })).toHaveClass("facts-column--workspace");
  });

  it("has the work tabs Next, Full checklist and Stuck?, and no buttons beside them (RAV-224)", async () => {
    mountHostView(true);
    const list = await screen.findByRole("tablist", { name: "Host work" });
    expect(within(list).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Next", "Full checklist", "Stuck?"]);
    expect(screen.getByRole("tab", { name: "Next" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "Log" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Findings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Full checklist" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Stuck\?/ })).toBeNull();
  });

  it.each([
    ["Next", "⌥1"],
    ["Full checklist", "⌥2"],
    ["Stuck?", "H"],
  ])("the %s tab names its key, %s, in its tooltip", async (name, key) => {
    mountHostView(true);
    const t = await screen.findByRole("tab", { name });
    act(() => t.focus());
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent(new RegExp(`^${name.replace("?", "\\?")}`));
    expect(within(tip).getByText(key)).toHaveClass("tooltip__key");
  });

  it("⌥2 selects Full checklist, every stage; ⌥3 Stuck?; ⌥1 Next", async () => {
    const user = userEvent.setup();
    mountHostView(true);
    await screen.findByRole("tab", { name: "Next" });
    await user.keyboard("{Alt>}2{/Alt}");
    expect(screen.getByRole("tab", { name: "Full checklist" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("tabpanel", { name: "Full checklist" })).toBeInTheDocument();
    await user.keyboard("{Alt>}3{/Alt}");
    expect(screen.getByRole("tab", { name: "Stuck?" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Alt>}1{/Alt}");
    expect(screen.getByRole("tab", { name: "Next" })).toHaveAttribute("aria-selected", "true");
  });

  it("H selects Stuck?, its content in the column, not a drawer at the right edge", async () => {
    const user = userEvent.setup();
    mountHostView(true);
    await screen.findByRole("tab", { name: "Next" });
    await user.keyboard("h");
    expect(screen.getByRole("tab", { name: "Stuck?" })).toHaveAttribute("aria-selected", "true");
    const panel = screen.getByRole("tabpanel", { name: "Stuck?" });
    expect(await within(panel).findByText("After a foothold")).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: /^Stuck on/ })).toBeNull();
    // Pressed again, H stays on Stuck?: it picks the tab, as ⌥3 does.
    await user.keyboard("h");
    expect(screen.getByRole("tab", { name: "Stuck?" })).toHaveAttribute("aria-selected", "true");
  });

  it("a step Stuck? names opens in Full checklist", async () => {
    const user = userEvent.setup();
    m.hostsList.mockResolvedValue([{ ...H1, access: "none", os: "linux", boardColumn: "information-gathering" }]);
    m.checklistList.mockResolvedValue([{ ownerId: "h1", goalId: "h-foot-arrived", status: "na", notes: null, completedAt: null, auto: false, autoFrom: null, evidence: [], updatedAt: 1 }]);
    mountHostView(true);
    await screen.findByRole("tab", { name: "Next" });
    await user.keyboard("h");
    const skipped = await screen.findByRole("region", { name: "Skipped steps" });
    await user.click(within(skipped).getByRole("button"));
    expect(screen.getByRole("tab", { name: "Full checklist" })).toHaveAttribute("aria-selected", "true");
    const row = await waitFor(() => document.querySelector<HTMLElement>('li[data-goal-id="h-foot-arrived"]')!);
    expect(within(row).getByRole("button", { name: /^Collapse/ })).toBeInTheDocument();
  });

  it("a goal asked for on arrival (a Stuck check line) opens in Full checklist", async () => {
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={[{ pathname: "/e/e1/h/h1", state: { goalId: "h-foot-arrived" } }]}>
          <HostView engagementId="e1" hostId="h1" workspace />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("tab", { name: "Full checklist" })).toHaveAttribute("aria-selected", "true");
  });

  it("lists ⌥1–3 for the work tabs and H for Stuck? in the Shortcuts popover", async () => {
    mountHostView(true);
    await screen.findByRole("tab", { name: "Next" });
    const hints = usePageShortcutsStore.getState().page?.hints ?? [];
    expect(hints).toEqual(expect.arrayContaining([
      expect.objectContaining({ keys: "⌥1–3", label: "tabs" }),
      expect.objectContaining({ keys: "H", label: "stuck" }),
    ]));
  });

  it("lays the body out as facts, a 1px divider, then work, each column with 24 at its foot (design §2.2)", async () => {
    mountHostView(true);
    await screen.findByRole("region", { name: "Facts" });
    expect(document.querySelector(".host-view__body > .host-view__divider")).toHaveAttribute("aria-hidden");
    const scss = readFileSync("src/features/hosts/HostView/HostView.scss", "utf8");
    expect(scss).toMatch(/grid-template-columns: minmax\(16rem, 1fr\) 1px minmax\(0, 1\.4fr\);/);
    expect(scss).toMatch(/\.host-view__divider \{\s*background-color: var\(--line\);/);
    expect(scss).toMatch(/\.host-view__facts \{\s*max-height: none;\s*padding-bottom: var\(--space-xl\);/);
    expect(scss).toMatch(/\.host-view__panel \{\s*border-top: 0;\s*padding-top: var\(--space-lg\);\s*padding-bottom: var\(--space-xl\);/);
  });

  it("an entry the facts link to opens in the host's own log tab, open (design §2.2, §2.7)", async () => {
    const user = userEvent.setup();
    const OUT = "2: eth0: <BROADCAST,UP> mtu 1500\n    inet 10.10.10.5/24 brd 10.10.10.255 scope global eth0\n3: eth1: <BROADCAST,UP> mtu 1500\n    inet 172.16.5.10/24 brd 172.16.5.255 scope global eth1";
    m.logList.mockResolvedValue([{ ...entry("ipa", "ip a on dc01", T, ["h1"]), kind: "command", content: { kind: "command", blocks: [{ command: "ip a", output: OUT }] } }]);
    m.interfaceDismissalsList.mockResolvedValue([]);
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={["/e/e1/h/h1"]}>
          <Routes>
            <Route path="/e/:id/h/:hostId" element={<HostView engagementId="e1" hostId="h1" workspace />} />
            <Route path="/e/:id/log/:hostId" element={<Arrived />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "172.16.5.0/24" }));
    expect(await screen.findByTestId("arrived")).toHaveTextContent('/e/e1/log/h1 {"openEntry":"ipa"}');
  });
});
