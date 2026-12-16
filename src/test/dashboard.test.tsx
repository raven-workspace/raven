import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { dateRange, relativeTime, timeLeft } from "../features/engagements/format";
import { resumeEngagement } from "../features/engagements/Resume/Resume";
import { useNotesStore } from "../features/notes/useNotesStore";
import { useEditorTabsStore } from "../features/workspace/useEditorTabsStore";
import { api } from "../lib/api";
import type { Engagement } from "../types/engagement";
import type { Host } from "../types/host";
import { RavenError } from "../types/errors";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const HOUR = 3_600_000;
const MIN = 60_000;

function eng(over: Partial<Engagement> & Pick<Engagement, "id" | "name">): Engagement {
  return {
    kind: "lab",
    client: null,
    subLabel: null,
    scopeCidrs: [],
    domain: null,
    startsAt: null,
    endsAt: null,
    timeboxStart: null,
    timeboxMinutes: null,
    status: "active",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    lastActivityAt: null,
    lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
    ...over,
  };
}

let list: Engagement[];

function fixtures(): Engagement[] {
  const now = Date.now();
  return [
    eng({
      id: "e1",
      name: "Lab A",
      kind: "exam-sim",
      subLabel: "AD + 3 standalone",
      timeboxStart: now - 2 * HOUR,
      timeboxMinutes: 1425,
      lastActivityAt: now - 12 * MIN,
      lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
    }),
    eng({ id: "e4", name: "Acme Corp internal", kind: "client", client: "Acme Corp", subLabel: "assumed breach" }),
    eng({ id: "e2", name: "Acme", kind: "lab", status: "archived" }),
    eng({ id: "e3", name: "Internal", kind: "client", client: "Globex", status: "archived" }),
  ];
}

function mount(path = "/") {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  list = fixtures();
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.vaultLock.mockResolvedValue(null);
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)", "Docker build", "Mac"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
  m.backupsList.mockResolvedValue([]);
  m.engagementFolder.mockResolvedValue({ path: "/Users/op/Raven.noindex/lab", display: "~/Raven.noindex/lab", planned: true, missing: false });
  m.diskEncryption.mockResolvedValue("on");
  m.engagementsProgress.mockResolvedValue({});
  m.hostsList.mockResolvedValue([]);
  m.hopsList.mockResolvedValue([]);
  m.subnetsList.mockResolvedValue([]);
  m.tunnelsList.mockResolvedValue([]);
  m.engagementsList.mockImplementation(async () => list);
  m.engagementGet.mockImplementation(async (id) => {
    const e = list.find((x) => x.id === id);
    if (!e) throw new RavenError("not_found", "not found");
    return e;
  });
});
afterEach(() => vi.useRealTimers());

describe("format", () => {
  it("timeLeft formats", () => {
    const start = 1_700_000_000_000;
    const now = start + 9 * HOUR + 35 * MIN; // 23h45m timebox: 14h 10m left
    expect(timeLeft(start, 1425, now)).toBe("14h 10m left");
    expect(timeLeft(start, 1425, start + 1425 * MIN)).toBe("Time's up");
    expect(timeLeft(start, 1425, start + 2000 * MIN)).toBe("Time's up");
    expect(timeLeft(null, 1425, now)).toBe("Not started");
    expect(timeLeft(start, 1425, start - MIN)).toBe("Not started");
  });

  it("dateRange and relativeTime", () => {
    const y = new Date().getFullYear();
    expect(dateRange(new Date(y, 10, 10).getTime(), new Date(y, 10, 14).getTime())).toBe("Nov 10 – Nov 14");
    const now = Date.now();
    expect(relativeTime(now - 12 * MIN, now)).toBe("12m ago");
    expect(relativeTime(now - 3 * HOUR, now)).toBe("3h ago");
    expect(relativeTime(now - 50 * HOUR, now)).toBe("2d ago");
  });
});

describe("dashboard", () => {
  it("cards and the past table show rooted and flags; the past table's Result too", async () => {
    // No activity, so no Resume box: Lab A stays a card.
    list[0]!.lastActivityAt = null;
    m.engagementsProgress.mockResolvedValue({
      e1: { hostsTotal: 3, hostsRooted: 1, flagsFound: 2, flagsTotal: 4 },
      e2: { hostsTotal: 2, hostsRooted: 2, flagsFound: 3, flagsTotal: 4 },
    });
    mount();
    const active = await screen.findByRole("region", { name: "Active" });
    expect(await within(active).findByText("1/3")).toBeInTheDocument();
    expect(within(active).getByText("2/4")).toBeInTheDocument();
    expect(within(active).getAllByText("No hosts yet")).toHaveLength(1);

    const row = screen.getByRole("row", { name: /Acme/ });
    expect(within(row).getByText("2/2")).toHaveClass("past-table__stat-value--all"); // every host rooted
    expect(within(row).getByText("3/4")).toBeInTheDocument();
    // No hosts, no result.
    expect(within(screen.getByRole("row", { name: /Internal/ })).queryByText("Rooted")).not.toBeInTheDocument();
  });

  it("a client engagement leaves out rooted and flags on its card and in the past table (RAV-173)", async () => {
    // No activity, so no Resume box: Lab A stays a card.
    list[0]!.lastActivityAt = null;
    m.engagementsProgress.mockResolvedValue({
      e1: { hostsTotal: 3, hostsRooted: 1, flagsFound: 2, flagsTotal: 4 },
      e4: { hostsTotal: 6, hostsRooted: 5, flagsFound: 1, flagsTotal: 12 },
      e2: { hostsTotal: 2, hostsRooted: 2, flagsFound: 3, flagsTotal: 4 },
      e3: { hostsTotal: 5, hostsRooted: 3, flagsFound: 2, flagsTotal: 10 },
    });
    const { container } = mount();
    const active = await screen.findByRole("region", { name: "Active" });
    // The exam sim keeps its score; the client card has hosts but shows neither stat, nor "No hosts yet".
    expect(await within(active).findByText("1/3")).toBeInTheDocument();
    expect(within(active).getAllByText("Rooted")).toHaveLength(1);
    expect(within(active).getAllByText("Flags")).toHaveLength(1);
    expect(within(active).queryByText("5/6")).not.toBeInTheDocument();
    expect(within(active).queryByText("1/12")).not.toBeInTheDocument();
    expect(within(active).queryByText("No hosts yet")).not.toBeInTheDocument();
    // Pips only on the exam sim's card: its three hosts.
    expect(container.querySelectorAll(".host-pips")).toHaveLength(1);
    expect(container.querySelectorAll(".host-pips__pip")).toHaveLength(3);

    // The past lab row keeps its numbers; the client row shows the table's empty mark.
    const lab = screen.getByRole("row", { name: /Acme/ });
    expect(within(lab).getByText("2/2")).toBeInTheDocument();
    const client = screen.getByRole("row", { name: /Internal/ });
    expect(within(client).queryByText("Rooted")).not.toBeInTheDocument();
    expect(within(client).queryByText("3/5")).not.toBeInTheDocument();
    expect(within(client).queryByText("0")).not.toBeInTheDocument();
    expect(within(client).getAllByRole("cell")[3]).toHaveTextContent(/^—$/);
  });

  it("lists active as cards and archived in past table", async () => {
    // Lab A has activity, so it takes the Resume box and isn't repeated in Active (design §4.3).
    mount();
    const resume = await screen.findByRole("region", { name: "Resume" });
    expect(within(resume).getByRole("heading", { name: "Lab A" })).toBeInTheDocument();
    expect(within(resume).getByText("exam sim")).toBeInTheDocument();
    expect(within(resume).getByText("AD + 3 standalone")).toBeInTheDocument();
    expect(within(resume).getByText(/^21h 4[45]m left$/)).toBeInTheDocument();
    expect(within(resume).getByText(/12m ago/)).toBeInTheDocument();

    const active = screen.getByRole("region", { name: "Active" });
    expect(within(active).queryByText("Lab A")).not.toBeInTheDocument();
    expect(within(active).getByText("Acme Corp internal")).toBeInTheDocument();
    // No hosts yet: one plain line, not "Rooted 0/0 Flags 0/0".
    expect(within(active).getAllByText("No hosts yet")).toHaveLength(1);
    expect(within(active).queryByText("Rooted")).not.toBeInTheDocument();
    expect(within(active).queryByText("Acme")).not.toBeInTheDocument();

    const table = screen.getByRole("table");
    expect(within(table).getByText("Acme")).toBeInTheDocument();
    expect(within(table).getByText("Internal")).toBeInTheDocument();
    expect(within(table).queryByText("Lab A")).not.toBeInTheDocument();
    for (const h of ["Engagement", "Kind", "Dates", "Result", "Report"]) {
      expect(within(table).getByRole("columnheader", { name: h })).toBeInTheDocument();
    }
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
  });

  it("clicking a card opens the engagement", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("link", { name: /Acme Corp internal/ }));
    expect(await within(await screen.findByRole("main")).findByText("No hosts yet")).toBeInTheDocument();
  });

  it("past search filters by name and client", async () => {
    const user = userEvent.setup();
    mount();
    const table = await screen.findByRole("table");
    const search = screen.getByRole("searchbox", { name: "Search past engagements" });
    await user.type(search, "GLOBEX");
    expect(within(table).getByText("Internal")).toBeInTheDocument();
    expect(within(table).queryByText("Acme")).not.toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "acm");
    expect(within(table).getByText("Acme")).toBeInTheDocument();
    expect(within(table).queryByText("Internal")).not.toBeInTheDocument();
  });

  it("with no engagement at all, shows the first run and nothing else (design §4.7)", async () => {
    list = [];
    mount();
    const title = await screen.findByRole("heading", { level: 1, name: "No engagements yet" });
    const page = title.closest(".first-run") as HTMLElement;
    expect(within(page).getByRole("img", { name: "Raven" })).toBeInTheDocument();
    expect(within(page).getByText("An engagement holds one exam sim, lab or client job: its scope, hosts, log and findings.")).toBeInTheDocument();
    expect(within(page).getAllByRole("button").map((b) => [b.textContent, b.getAttribute("data-variant")])).toEqual([
      ["New engagement ⌘N", "primary"],
      ["Open the Manual", "ghost"],
    ]);
    // No view header, Resume, Active or Past.
    expect(screen.queryByRole("heading", { name: "Engagements" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Active" })).toBeNull();
    expect(screen.queryByRole("searchbox", { name: "Search past engagements" })).toBeNull();
  });

  it("the first run's New engagement opens New engagement, and so does ⌘N", async () => {
    const user = userEvent.setup();
    list = [];
    mount();
    const page = (await screen.findByRole("heading", { name: "No engagements yet" })).closest(".first-run") as HTMLElement;
    await user.click(within(page).getByRole("button", { name: /New engagement/ }));
    expect(await screen.findByRole("dialog", { name: "New engagement" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.keyboard("{Meta>}n{/Meta}");
    expect(await screen.findByRole("dialog", { name: "New engagement" })).toBeInTheDocument();
  });

  it("the first run's Open the Manual opens the Manual", async () => {
    const user = userEvent.setup();
    list = [];
    m.fieldManualLoad.mockResolvedValue(null);
    mount();
    await user.click(await screen.findByRole("button", { name: "Open the Manual" }));
    expect(await screen.findByText(/Import your Field Manual/)).toBeInTheDocument();
  });

  it("the header's New engagement is ghost while Resume shows, with ⌘N (design §4.2)", async () => {
    mount();
    await screen.findByRole("table");
    const header = screen.getByRole("banner");
    const button = within(header).getByRole("button", { name: /New engagement/ });
    expect(button).toHaveAttribute("data-variant", "ghost");
    expect(button).toHaveTextContent("⌘N");
  });

  it("cmd+N opens new engagement dialog", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("table");
    await user.keyboard("{Meta>}n{/Meta}");
    expect(await screen.findByRole("dialog", { name: "New engagement" })).toBeInTheDocument();
  });

  it("cmd+N does nothing while typing in the past search", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("table");
    const search = screen.getByRole("searchbox", { name: "Search past engagements" });
    await user.click(search);
    await user.type(search, "rel");
    // fireEvent: user-event would also type the "n" into the field, which ⌘N never does on macOS.
    const ev = fireEvent.keyDown(search, { key: "n", metaKey: true });
    expect(ev).toBe(true); // not preventDefault-ed: the field keeps the key
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(search).toHaveFocus();
    expect(search).toHaveValue("rel");
  });

  it("cmd+N with a dialog already open changes nothing", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("table");
    await user.keyboard("{Meta>}n{/Meta}");
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });
    const name = within(dialog).getByLabelText("Name");
    await user.type(name, "Draft");
    expect(name).toHaveValue("Draft");
    fireEvent.keyDown(name, { key: "n", metaKey: true });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "New engagement" })).toBe(dialog);
    expect(name).toHaveValue("Draft");
    expect(name).toHaveFocus();
  });

  it("timebox_fields_only_for_exam_sim", async () => {
    const user = userEvent.setup();
    m.engagementCreate.mockImplementation(async (input) => eng({ id: "n1", ...input, kind: input.kind } as Engagement));
    mount();
    await screen.findByRole("table");
    await user.keyboard("{Meta>}n{/Meta}");
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });

    await user.click(within(dialog).getByRole("radio", { name: "Exam sim" }));
    expect(within(dialog).getByLabelText("Timebox start")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Hours")).toHaveValue(23);
    expect(within(dialog).getByLabelText("Minutes")).toHaveValue(45);
    expect(within(dialog).queryByLabelText("Client")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("radio", { name: "Client" }));
    expect(within(dialog).getByLabelText("Client")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Timebox start")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("radio", { name: "Lab" }));
    expect(within(dialog).queryByLabelText("Timebox start")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Hours")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Client")).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Name"), "Acme 2");
    await user.type(within(dialog).getByLabelText("Scope"), " 10.10.0.0/24 \n\n  10.10.66.5\n");
    await user.click(within(dialog).getByRole("button", { name: "Create engagement" }));

    await vi.waitFor(() => expect(m.engagementCreate).toHaveBeenCalledTimes(1));
    const input = m.engagementCreate.mock.calls[0]![0];
    expect(input.name).toBe("Acme 2");
    expect(input.kind).toBe("lab");
    expect(input.scopeCidrs).toEqual(["10.10.0.0/24", "10.10.66.5"]);
    expect(input.timeboxStart ?? null).toBeNull();
    expect(input.timeboxMinutes ?? null).toBeNull();
    expect(input.client ?? null).toBeNull();
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("a scope label after a range sets its subnet's segment once; the stored scope keeps only the ranges", async () => {
    const user = userEvent.setup();
    m.engagementCreate.mockImplementation(async (input) => eng({ id: "n1", ...input } as Engagement));
    // 10.0.10.0/24 already has a segment, set by hand: the label leaves it. 10.0.20.0/24 has only a name: kept.
    m.subnetsList.mockResolvedValue([
      { engagementId: "n1", cidr: "10.0.10.0/24", segment: "dmz", name: null, nameDismissedAt: null, updatedAt: 1 },
      { engagementId: "n1", cidr: "10.0.20.0/24", segment: null, name: "Workstations", nameDismissedAt: null, updatedAt: 1 },
    ]);
    m.subnetSet.mockResolvedValue(null);
    mount();
    await screen.findByRole("table");
    await user.keyboard("{Meta>}n{/Meta}");
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });
    await user.type(within(dialog).getByLabelText("Name"), "Northwind");
    await user.type(
      within(dialog).getByLabelText("Scope"),
      "203.0.113.0/28 # external\n10.0.10.0/24 # internal\n10.0.20.0/24 # Internal\n10.0.30.0/24 # guest wifi\n10.0.40.5",
    );
    await user.click(within(dialog).getByRole("button", { name: "Create engagement" }));
    await vi.waitFor(() => expect(m.engagementCreate).toHaveBeenCalledTimes(1));
    expect(m.engagementCreate.mock.calls[0]![0].scopeCidrs).toEqual(["203.0.113.0/28", "10.0.10.0/24", "10.0.20.0/24", "10.0.30.0/24", "10.0.40.5"]);
    await vi.waitFor(() => expect(m.subnetSet).toHaveBeenCalledTimes(2));
    expect(m.subnetSet.mock.calls).toEqual([
      ["n1", "203.0.113.0/24", { segment: "public", name: null }],
      ["n1", "10.0.20.0/24", { segment: "internal", name: "Workstations" }],
    ]);
  });

  it("a subnet set to No segment (stored none) keeps it: its scope label writes nothing over it (RAV-314)", async () => {
    const user = userEvent.setup();
    m.engagementCreate.mockImplementation(async (input) => eng({ id: "n1", ...input } as Engagement));
    m.subnetsList.mockResolvedValue([
      { engagementId: "n1", cidr: "10.0.10.0/24", segment: "none", name: null, nameDismissedAt: null, updatedAt: 1 },
    ]);
    m.subnetSet.mockResolvedValue(null);
    mount();
    await screen.findByRole("table");
    await user.keyboard("{Meta>}n{/Meta}");
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });
    await user.type(within(dialog).getByLabelText("Name"), "Northwind");
    await user.type(within(dialog).getByLabelText("Scope"), "10.0.10.0/24 # internal\n10.0.20.0/24 # internal");
    await user.click(within(dialog).getByRole("button", { name: "Create engagement" }));
    await vi.waitFor(() => expect(m.subnetSet).toHaveBeenCalledTimes(1));
    expect(m.subnetSet.mock.calls).toEqual([["n1", "10.0.20.0/24", { segment: "internal", name: null }]]);
  });

  it("exam sim submits a 23h 45m timebox and the local start time", async () => {
    const user = userEvent.setup();
    m.engagementCreate.mockImplementation(async (input) => eng({ id: "n1", ...input } as Engagement));
    mount();
    await screen.findByRole("table");
    await user.keyboard("{Meta>}n{/Meta}");
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });
    await user.click(within(dialog).getByRole("radio", { name: "Exam sim" }));
    await user.type(within(dialog).getByLabelText("Name"), "Lab B");
    fireEvent.change(within(dialog).getByLabelText("Timebox start"), { target: { value: "2026-11-10T09:30" } });
    await user.click(within(dialog).getByRole("button", { name: "Create engagement" }));
    await vi.waitFor(() => expect(m.engagementCreate).toHaveBeenCalledTimes(1));
    const input = m.engagementCreate.mock.calls[0]![0];
    expect(input.kind).toBe("exam-sim");
    expect(input.timeboxMinutes).toBe(1425);
    expect(input.timeboxStart).toBe(new Date(2026, 10, 10, 9, 30).getTime());
  });

  it("create shows field error from server", async () => {
    const user = userEvent.setup();
    m.engagementCreate.mockRejectedValue(new RavenError("validation", "invalid IPv4 CIDR: 10.0.0.300", "scopeCidrs"));
    mount();
    await screen.findByRole("table");
    await user.keyboard("{Meta>}n{/Meta}");
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });
    await user.type(within(dialog).getByLabelText("Name"), "Bad scope");
    await user.type(within(dialog).getByLabelText("Scope"), "10.0.0.300");
    await user.click(within(dialog).getByRole("button", { name: "Create engagement" }));
    expect(await within(dialog).findByText(/invalid IPv4 CIDR: 10\.0\.0\.300/i)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Scope")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("dialog", { name: "New engagement" })).toBeInTheDocument();
  });

  it("autolock_with_open_dialog_discards_draft_cleanly", async () => {
    m.settingsGet.mockResolvedValue({ autoLockMinutes: 1, backupRetention: 14, machines: ["Kali (VM)", "Docker build", "Mac"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
    m.vaultUnlock.mockResolvedValue({ migratedFrom: 3, migratedTo: 3, dailyBackup: null, dailyBackupError: null });
    vi.useFakeTimers({ shouldAdvanceTime: false });
    mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getAllByRole("button", { name: /New engagement/ })[0]!);
    const dialog = screen.getByRole("dialog", { name: "New engagement" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Secret draft" } });
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Secret draft");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(m.vaultLock).toHaveBeenCalled();
    const pw = screen.getByLabelText("Password");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Secret draft")).not.toBeInTheDocument();
    expect(m.engagementCreate).not.toHaveBeenCalled();

    fireEvent.change(pw, { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /New engagement/ })[0]!);
    expect(within(screen.getByRole("dialog", { name: "New engagement" })).getByLabelText("Name")).toHaveValue("");
    expect(m.engagementCreate).not.toHaveBeenCalled();
  });
});

describe("engagement shell", () => {
  it("shows sections, the hosts group and the board placeholder", async () => {
    mount("/e/e1");
    expect(await screen.findByRole("heading", { name: "Lab A" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Engagement" });
    for (const s of ["Board", "Log", "Credentials", "Findings", "Network", "Engagement checklist", "Report"]) {
      expect(within(nav).getByRole("link", { name: new RegExp(s) })).toBeInTheDocument();
    }
    expect(within(nav).getByRole("link", { name: /Board/ })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByText("Hosts")).toBeInTheDocument();
    expect(await within(nav).findByText("No hosts yet")).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getByText("No hosts yet")).toBeInTheDocument();
    const strip = screen.getByRole("status", { name: "Engagement status" });
    expect(within(strip).getByText(/left$/)).toBeInTheDocument();
  });

  it("number keys switch sections, but not while typing or in a dialog", async () => {
    const user = userEvent.setup();
    mount("/e/e1");
    const nav = await screen.findByRole("navigation", { name: "Engagement" });
    await user.keyboard("2");
    expect(within(nav).getByRole("link", { name: /Log/ })).toHaveAttribute("aria-current", "page");
    await user.keyboard("5");
    expect(within(nav).getByRole("link", { name: /Network/ })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("region", { name: "Network" })).toBeInTheDocument();
    await user.keyboard("7");
    expect(within(nav).getByRole("link", { name: /Report/ })).toHaveAttribute("aria-current", "page");

    await user.click(screen.getByRole("button", { name: "Edit engagement" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit engagement" });
    await user.type(within(dialog).getByLabelText("Sub-label"), "3");
    // Radix hides the background from the a11y tree while the dialog is open.
    expect(within(nav).getByRole("link", { name: /Report/, hidden: true })).toHaveAttribute("aria-current", "page");
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // Esc closed the dialog only; still in the shell.
    expect(screen.getByRole("navigation", { name: "Engagement" })).toBeInTheDocument();
    await user.keyboard("1");
    expect(within(nav).getByRole("link", { name: /Board/ })).toHaveAttribute("aria-current", "page");
  });

  it("Esc returns to the dashboard", async () => {
    const user = userEvent.setup();
    mount("/e/e1");
    await screen.findByRole("navigation", { name: "Engagement" });
    await user.keyboard("{Escape}");
    expect(await screen.findByTestId("app-root")).toBeInTheDocument();
  });

  it("archive and unarchive, from the Engagements view's actions menus, use engagementSetStatus when there is nothing to close out", async () => {
    const user = userEvent.setup();
    m.engagementSetStatus.mockImplementation(async (id, status) => {
      list = list.map((e) => (e.id === id ? { ...e, status } : e));
      return list.find((e) => e.id === id)!;
    });
    // No engagement folder with files in it: Archive asks nothing (RAV-119).
    m.engagementCloseOutPlan.mockResolvedValue({ folder: null, openSessions: [] });
    mount();
    // Lab A is the Resume box's engagement.
    const resume = await screen.findByRole("region", { name: "Resume" });
    await user.click(within(resume).getByRole("button", { name: "Actions for Lab A" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Archive" }));
    await waitFor(() => expect(m.engagementSetStatus).toHaveBeenCalledWith("e1", "archived"));
    expect(m.engagementCloseOutPlan).toHaveBeenCalledWith("e1");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const row = await screen.findByRole("row", { name: /Lab A/ });
    await user.click(within(row).getByRole("button", { name: "Actions for Lab A" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Unarchive" }));
    await waitFor(() => expect(m.engagementSetStatus).toHaveBeenLastCalledWith("e1", "active"));
    expect(m.engagementCloseOutPlan).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
  });

  it("nothing inside an engagement archives it (design §4.9)", async () => {
    mount("/e/e1");
    await screen.findByRole("button", { name: "Edit engagement" });
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument();
  });

  async function openDeleteConfirm(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: "Edit engagement" }));
    await user.click(await screen.findByRole("button", { name: "Delete engagement" }));
  }

  it("engagement header has no Delete button", async () => {
    mount("/e/e1");
    await screen.findByRole("button", { name: "Edit engagement" });
    expect(screen.queryByRole("button", { name: /^Delete/ })).not.toBeInTheDocument();
  });

  it("Tab reaches Delete engagement in the edit dialog; Enter opens the confirm; Esc closes only the confirm", async () => {
    const user = userEvent.setup();
    mount("/e/e1");
    await user.click(await screen.findByRole("button", { name: "Edit engagement" }));
    const edit = await screen.findByRole("dialog", { name: "Edit engagement" });
    const del = within(edit).getByRole("button", { name: "Delete engagement" });
    for (let i = 0; i < 40 && document.activeElement !== del; i++) await user.tab();
    expect(del).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Delete engagement" })).toBeInTheDocument();
    expect(m.engagementDelete).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete engagement" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Edit engagement" })).toBeInTheDocument();
  });

  it("delete requires typing the name", async () => {
    const user = userEvent.setup();
    m.engagementDelete.mockImplementation(async (id) => {
      list = list.filter((e) => e.id !== id);
      return null;
    });
    mount("/e/e1");
    await openDeleteConfirm(user);
    const dialog = await screen.findByRole("dialog", { name: "Delete engagement" });
    const confirm = within(dialog).getByRole("button", { name: "Delete engagement" });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText(/Type the engagement name/);
    await user.type(input, "Lab");
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(m.engagementDelete).not.toHaveBeenCalled();
    await user.type(input, " A");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(m.engagementDelete).toHaveBeenCalledWith("e1");
    expect(await screen.findByTestId("app-root")).toBeInTheDocument();
  });

  it("deleting an engagement drops its unsaved note text and keeps other engagements", async () => {
    const user = userEvent.setup();
    m.engagementDelete.mockResolvedValue(null);
    m.notesList.mockResolvedValue([]);
    m.noteSave.mockImplementation(async (engagementId, hostId, body, isPrivate) => ({
      ownerId: hostId ?? engagementId, engagementId, hostId, body, private: isPrivate, updatedAt: 1,
    }));
    mount("/e/e1");
    await openDeleteConfirm(user);
    useNotesStore.setState({
      pending: {
        "e1:": { engagementId: "e1", hostId: null, body: "? gone", private: false },
        "e1:h1": { engagementId: "e1", hostId: "h1", body: "? gone too", private: false },
        "e2:": { engagementId: "e2", hostId: null, body: "? kept", private: false },
      },
      errors: { "e1:h1": "not found" },
    });
    const dialog = await screen.findByRole("dialog", { name: "Delete engagement" });
    await user.type(within(dialog).getByLabelText(/Type the engagement name/), "Lab A");
    await user.click(within(dialog).getByRole("button", { name: "Delete engagement" }));
    await vi.waitFor(() => expect(m.engagementDelete).toHaveBeenCalledWith("e1"));
    // Only the other engagement's text was left to save.
    await vi.waitFor(() => expect(useNotesStore.getState().pending).toEqual({}));
    expect(m.noteSave.mock.calls.map((c) => c[0])).not.toContain("e1");
    expect(m.noteSave).toHaveBeenCalledWith("e2", null, "? kept", false);
    expect(useNotesStore.getState().errors).toEqual({});
    useNotesStore.setState({ pending: {}, errors: {} });
  });

  it("edit prefills and saves with engagementUpdate", async () => {
    const user = userEvent.setup();
    m.engagementUpdate.mockImplementation(
      async (id, input) => ({ ...list.find((e) => e.id === id)!, ...input }) as Engagement,
    );
    mount("/e/e1");
    await user.click(await screen.findByRole("button", { name: "Edit engagement" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit engagement" });
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Lab A");
    expect(within(dialog).getByRole("radio", { name: "Exam sim" })).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).getByLabelText("Hours")).toHaveValue(23);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(m.engagementUpdate).toHaveBeenCalledTimes(1));
    const [id, input] = m.engagementUpdate.mock.calls[0]!;
    expect(id).toBe("e1");
    expect(input.timeboxMinutes).toBe(1425);
    expect(input.timeboxStart).toBe(list[0]!.timeboxStart);
  });
});

describe("Resume (design §4.3, §4.8)", () => {
  beforeEach(() => {
    localStorage.clear();
    useEditorTabsStore.getState().reset();
    m.findingsList.mockResolvedValue([]);
    m.notesList.mockResolvedValue([]);
    m.cleanupCounts.mockResolvedValue({});
  });

  const opened = async () => {
    expect(await screen.findByRole("main")).toBeInTheDocument();
    expect(screen.queryByTestId("app-root")).not.toBeInTheDocument();
  };

  it("picks the active engagement with the latest activity, and none when no active one has any", () => {
    const now = Date.now();
    const a = eng({ id: "a", name: "A", lastActivityAt: now - 5 * MIN });
    const b = eng({ id: "b", name: "B", lastActivityAt: now - MIN });
    const old = eng({ id: "c", name: "C", status: "archived", lastActivityAt: now });
    const idle = eng({ id: "d", name: "D" });
    expect(resumeEngagement([a, b, old, idle])?.id).toBe("b");
    expect(resumeEngagement([idle, old])).toBeNull();
    expect(resumeEngagement([])).toBeNull();
  });

  it("shows the last tab it was left on, read from its stored tabs; its board when there are none", async () => {
    const forge: Host = {
      id: "h1", engagementId: "e1", name: "forge.lab.local", ip: "10.10.10.5", os: null, boardColumn: "information-gathering",
      boardManual: false, dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false,
      access: "none", createdAt: 1, updatedAt: 1,
    };
    m.hostsList.mockResolvedValue([forge]);
    localStorage.setItem("raven.tabs.e1", JSON.stringify({ v: 1, tabs: ["/e/e1", "/e/e1/notes/h1"], active: "/e/e1/notes/h1" }));
    mount();
    const resume = await screen.findByRole("region", { name: "Resume" });
    expect(await within(resume).findByText("Notes: forge")).toBeInTheDocument();
    expect(within(resume).getByText(/^Left off on/)).toBeInTheDocument();
    // Peeking loads nothing: entering the engagement still restores its tabs from disk.
    expect(useEditorTabsStore.getState().byEngagement.e1).toBeUndefined();
  });

  it("names the board when nothing is stored", async () => {
    mount();
    const resume = await screen.findByRole("region", { name: "Resume" });
    expect(within(resume).getByText("Board")).toBeInTheDocument();
  });

  it("Resume opens the engagement; the box itself is no link", async () => {
    const user = userEvent.setup();
    mount();
    const resume = await screen.findByRole("region", { name: "Resume" });
    expect(within(resume).queryByRole("link")).not.toBeInTheDocument();
    const button = within(resume).getByRole("button", { name: /^Resume/ });
    expect(button).toHaveAttribute("data-variant", "primary");
    await user.click(button);
    await opened();
  });

  it("↩ on the page resumes", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("region", { name: "Resume" });
    expect(document.activeElement).toBe(document.body);
    await user.keyboard("{Enter}");
    await opened();
  });

  it("↩ in search or on another control doesn't resume", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("region", { name: "Resume" });
    const search = screen.getByRole("searchbox", { name: "Search past engagements" });
    await user.click(search);
    fireEvent.keyDown(search, { key: "Enter" });
    const link = screen.getByRole("link", { name: /Acme Corp internal/ });
    link.focus();
    // A plain keydown: the link's own Enter would follow it, which isn't Resume.
    fireEvent.keyDown(link, { key: "Enter" });
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
  });

  it("↩ with focus on an open actions menu's container doesn't resume", async () => {
    const user = userEvent.setup();
    mount();
    const active = await screen.findByRole("region", { name: "Active" });
    await user.click(within(active).getByRole("button", { name: "Actions for Acme Corp internal" }));
    const menu = await screen.findByRole("menu", { name: "Actions for Acme Corp internal" });
    // A click on the menu's padding puts focus on the container itself (Radix gives it tabindex=-1).
    menu.focus();
    expect(menu).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Enter" });
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
    expect(screen.getByRole("menu", { name: "Actions for Acme Corp internal" })).toBeInTheDocument();
  });

  it("the actions button is always shown and opens the card's actions menu for that engagement", async () => {
    const user = userEvent.setup();
    mount();
    const resume = await screen.findByRole("region", { name: "Resume" });
    await user.click(within(resume).getByRole("button", { name: "Actions for Lab A" }));
    const menu = await screen.findByRole("menu", { name: "Actions for Lab A" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open↵", "Edit…", "Duplicate as new…", "Archive"]);
  });

  it("New engagement is ghost while Resume shows, primary without it", async () => {
    const { unmount } = mount();
    await screen.findByRole("region", { name: "Resume" });
    expect(within(screen.getByRole("banner")).getByRole("button", { name: /New engagement/ })).toHaveAttribute("data-variant", "ghost");
    unmount();
    list[0]!.lastActivityAt = null;
    mount();
    await screen.findByRole("region", { name: "Active" });
    expect(screen.queryByRole("region", { name: "Resume" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("banner")).getByRole("button", { name: /New engagement/ })).toHaveAttribute("data-variant", "primary");
  });

  it("Active says Nothing else active. when only the Resume engagement is active, and today's note when none is", async () => {
    list = list.filter((e) => e.id !== "e4");
    const { unmount } = mount();
    const active = await screen.findByRole("region", { name: "Active" });
    expect(within(active).getByText("Nothing else active.")).toBeInTheDocument();
    unmount();
    list = list.filter((e) => e.status === "archived");
    mount();
    expect(await screen.findByText("Nothing active. Archived engagements are below.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Resume" })).not.toBeInTheDocument();
  });
});

describe("navigation", () => {
  it("the Raven title bar link goes home", async () => {
    const user = userEvent.setup();
    mount("/settings");
    await user.click(await screen.findByRole("link", { name: "Raven" }));
    expect(await screen.findByTestId("app-root")).toBeInTheDocument();
  });

  it("Esc on settings returns home", async () => {
    const user = userEvent.setup();
    mount("/settings");
    await screen.findByRole("heading", { name: "Settings" });
    await user.keyboard("{Escape}");
    expect(await screen.findByTestId("app-root")).toBeInTheDocument();
  });
});
