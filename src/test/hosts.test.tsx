import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../lib/api";
import type { Engagement } from "../types/engagement";
import { RavenError } from "../types/errors";
import type { Host } from "../types/host";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const E1: Engagement = {
  id: "e1",
  name: "Lab A",
  kind: "lab",
  client: null,
  subLabel: null,
  scopeCidrs: ["10.10.10.0/24"],
  domain: null,
  startsAt: null,
  endsAt: null,
  timeboxStart: null,
  timeboxMinutes: null,
  status: "active",
  createdAt: 1,
  updatedAt: 1,
  lastActivityAt: null,
  lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};

function host(over: Partial<Host> & Pick<Host, "id" | "name">): Host {
  return {
    engagementId: "e1",
    ip: null,
    os: null,
    boardColumn: "information-gathering",
    boardManual: false, dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false,
    access: "none",
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

let hosts: Host[];

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function mount(path = "/e/e1") {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <App />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  hosts = [
    host({ id: "h1", name: "dc01", ip: "10.10.10.5", boardColumn: "vulnerability-detection" }),
    host({ id: "h2", name: "web07", ip: "10.10.10.6", boardColumn: "reporting" }),
  ];
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
  m.engagementsList.mockResolvedValue([E1]);
  m.engagementGet.mockResolvedValue(E1);
  m.hostsList.mockImplementation(async () => hosts);
  m.engagementsProgress.mockResolvedValue({
    e1: { hostsTotal: 6, hostsRooted: 3, flagsFound: 7, flagsTotal: 9 },
  });
});

describe("hosts", () => {
  it("sidebar lists hosts and opens host route", async () => {
    const user = userEvent.setup();
    mount();
    const nav = await screen.findByRole("navigation", { name: "Engagement" });
    const dc = await within(nav).findByRole("link", { name: /dc01/ });
    expect(within(dc).getByRole("img", { name: "Vulnerability detection" })).toBeInTheDocument();
    expect(within(dc).getByText("10.10.10.5")).toHaveClass("engagement-sidebar__host-ip");
    expect(within(nav).getByRole("img", { name: "Reporting" })).toBeInTheDocument();
    await user.click(dc);
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1/h/h1");
    expect(within(nav).getByRole("link", { name: /dc01/ })).toHaveAttribute("aria-current", "page");
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("where")).toHaveTextContent(/^\/e\/e1$/);
  });

  it("add host dialog creates and shows field error for duplicate ip", async () => {
    const user = userEvent.setup();
    m.hostCreate.mockRejectedValueOnce(new RavenError("validation", "A host with this IP already exists", "ip"));
    mount();
    await user.click(await screen.findByRole("button", { name: "Add host" }));
    const dialog = await screen.findByRole("dialog", { name: "Add host" });
    await user.type(within(dialog).getByLabelText("Name"), "dc03");
    await user.type(within(dialog).getByLabelText("IP"), "10.10.10.5");
    await user.click(within(dialog).getByRole("button", { name: "Add host" }));
    expect(await within(dialog).findByText("A host with this IP already exists")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("IP")).toHaveAttribute("aria-invalid", "true");

    m.hostCreate.mockImplementationOnce(async (_id, input) => {
      const h = host({ id: "h3", name: input.name, ip: input.ip ?? null });
      hosts = [...hosts, h];
      return h;
    });
    const ip = within(dialog).getByLabelText("IP");
    await user.clear(ip);
    await user.type(ip, "10.10.10.9");
    await user.click(within(dialog).getByRole("button", { name: "Add host" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(m.hostCreate).toHaveBeenLastCalledWith("e1", { name: "dc03", ip: "10.10.10.9", os: null, access: "none", dualHomed: false });
    expect(await within(await screen.findByRole("navigation", { name: "Engagement" })).findByRole("link", { name: /dc03/ })).toBeInTheDocument();
  });

  it("number keys navigate section routes", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("navigation", { name: "Engagement" });
    await user.keyboard("2");
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1/s/log");
    await user.keyboard("6");
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1/s/checklist");
    await user.keyboard("1");
    expect(screen.getByTestId("where")).toHaveTextContent(/^\/e\/e1$/);
  });

  it("status strip shows progress from api", async () => {
    mount();
    const strip = await screen.findByRole("status", { name: "Engagement status" });
    expect(await within(strip).findByLabelText("Rooted 3/6")).toBeInTheDocument();
    expect(within(strip).getByLabelText("Flags 7/9")).toBeInTheDocument();
  });

  it("saving engagement scope refreshes hosts", async () => {
    const user = userEvent.setup();
    m.engagementUpdate.mockImplementation(async (_id, input) => ({ ...E1, ...input }) as Engagement);
    mount();
    await within(await screen.findByRole("navigation", { name: "Engagement" })).findByRole("link", { name: /dc01/ });
    expect(m.hostsList).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Edit engagement" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit engagement" });
    hosts = [...hosts, host({ id: "h4", name: "new04", ip: "10.10.10.20" })];
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(await screen.findByRole("navigation", { name: "Engagement" })).findByRole("link", { name: /new04/ })).toBeInTheDocument();
  });

  it("a lab host dialog has no AD-set control and does not send adSet", async () => {
    const user = userEvent.setup();
    m.hostUpdate.mockImplementation(async (id, input) => ({ ...hosts.find((h) => h.id === id)!, name: input.name }));
    mount("/e/e1/h/h1");
    const header = await screen.findByRole("region", { name: "Host" });
    await user.click(within(header).getByRole("button", { name: "Edit host" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit host" });
    expect(within(dialog).queryByRole("radiogroup", { name: "Part of the AD set" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(m.hostUpdate).toHaveBeenCalled());
    expect(m.hostUpdate.mock.calls[0]![1]).not.toHaveProperty("adSet");
  });

  it("the AD set chip is absent when the host is not effectively in the AD set", async () => {
    mount("/e/e1/h/h1");
    const header = await screen.findByRole("region", { name: "Host" });
    expect(within(header).getByText("dc01")).toBeInTheDocument();
    expect(within(header).queryByText("AD set")).not.toBeInTheDocument();
  });

  it("the AD set chip shows only in exam sims, even for a host that is effectively in the set", async () => {
    hosts = [host({ id: "h1", name: "dc01", ip: "10.10.10.5", adSetEffective: true })];
    mount("/e/e1/h/h1");
    const header = await screen.findByRole("region", { name: "Host" });
    expect(within(header).getByText("dc01")).toBeInTheDocument();
    await vi.waitFor(() => expect(m.engagementGet).toHaveBeenCalled());
    expect(within(header).queryByText("AD set")).not.toBeInTheDocument();
  });

  it("the AD-set toggle shows only in exam sims and saves on, off and automatic", async () => {
    const user = userEvent.setup();
    const exam: Engagement = { ...E1, kind: "exam-sim" };
    m.engagementsList.mockResolvedValue([exam]);
    m.engagementGet.mockResolvedValue(exam);
    hosts = [
      host({ id: "h1", name: "dc01", ip: "10.10.10.5", adSetEffective: true }),
      host({ id: "h2", name: "web07", ip: "10.10.10.6" }),
    ];
    m.servicesList.mockResolvedValue([]);
    m.hostUpdate.mockImplementation(async (id, input) => {
      const next = { ...hosts.find((h) => h.id === id)!, name: input.name, adSet: input.adSet ?? null };
      hosts = hosts.map((h) => (h.id === id ? next : h));
      return next;
    });
    mount("/e/e1/h/h1");
    const header = await screen.findByRole("region", { name: "Host" });
    expect(within(header).getByText("AD set")).toBeInTheDocument();
    const openDialog = async () => {
      await user.click(within(header).getByRole("button", { name: "Edit host" }));
      const dialog = await screen.findByRole("dialog", { name: "Edit host" });
      return { dialog, group: within(dialog).getByRole("radiogroup", { name: "Part of the AD set" }) };
    };
    // Automatic is the starting choice for a host with no stored value, and it saves null.
    let { dialog, group } = await openDialog();
    expect(within(group).getByRole("radio", { name: "Automatic" })).toHaveAttribute("aria-checked", "true");
    expect(group).toHaveAccessibleDescription("Automatic: on, domain controller ports open");
    const saveAs = async (n: number, choice: string | null, expected: boolean | null) => {
      if (choice) await user.click(within(group).getByRole("radio", { name: choice }));
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
      await vi.waitFor(() => expect(m.hostUpdate).toHaveBeenCalledTimes(n));
      expect(m.hostUpdate.mock.calls[n - 1]![1].adSet).toBe(expected);
      await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    };
    await saveAs(1, null, null);
    ({ dialog, group } = await openDialog());
    await saveAs(2, "Off", false);
    ({ dialog, group } = await openDialog());
    await saveAs(3, "On", true);
    // A host stored as on opens on On, says what its ports would make it, and Automatic resets it to null.
    ({ dialog, group } = await openDialog());
    expect(within(group).getByRole("radio", { name: "On" })).toHaveAttribute("aria-checked", "true");
    await vi.waitFor(() => expect(group).toHaveAccessibleDescription("Automatic: off, no domain controller ports open"));
    await saveAs(4, "Automatic", null);
  });

  it("a host stored On states no Automatic verdict until its services load", async () => {
    const user = userEvent.setup();
    const exam: Engagement = { ...E1, kind: "exam-sim" };
    m.engagementsList.mockResolvedValue([exam]);
    m.engagementGet.mockResolvedValue(exam);
    hosts = [host({ id: "h1", name: "dc01", ip: "10.10.10.5", adSet: true, adSetEffective: true })];
    let load!: (services: Awaited<ReturnType<typeof api.servicesList>>) => void;
    m.servicesList.mockReturnValue(new Promise((resolve) => (load = resolve)));
    mount("/e/e1/h/h1");
    const header = await screen.findByRole("region", { name: "Host" });
    await user.click(within(header).getByRole("button", { name: "Edit host" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit host" });
    const group = within(dialog).getByRole("radiogroup", { name: "Part of the AD set" });
    expect(group).toHaveAccessibleDescription("");
    expect(within(dialog).queryByText(/^Automatic:/)).not.toBeInTheDocument();
    const svc = (port: number) => ({
      id: `s${port}`, hostId: "h1", port, protocol: "tcp" as const, state: "open", nmapService: null, nmapVersion: null,
      confirmedProduct: null, confirmedVersion: null, confirmedEntryId: null, verdict: null, createdAt: 1, updatedAt: 1,
    });
    load([svc(88), svc(389)]);
    await vi.waitFor(() => expect(group).toHaveAccessibleDescription("Automatic: on, domain controller ports open"));
  });

  it("a new exam-sim host says what Automatic will do; arrows move the choice and wrap", async () => {
    const user = userEvent.setup();
    const exam: Engagement = { ...E1, kind: "exam-sim" };
    m.engagementsList.mockResolvedValue([exam]);
    m.engagementGet.mockResolvedValue(exam);
    m.hostCreate.mockImplementation(async (_e, input) => host({ id: "h9", name: input.name }));
    mount();
    await user.click(await screen.findByRole("button", { name: "Add host" }));
    const dialog = await screen.findByRole("dialog", { name: "Add host" });
    const group = await within(dialog).findByRole("radiogroup", { name: "Part of the AD set" });
    expect(group).toHaveAccessibleDescription("Automatic turns it on when 88 and 389 are open, as on a domain controller");
    const radio = (name: string) => within(group).getByRole("radio", { name });
    // One tab stop: the chosen option.
    expect(radio("Automatic")).toHaveAttribute("tabindex", "0");
    expect(radio("On")).toHaveAttribute("tabindex", "-1");
    radio("Automatic").focus();
    await user.keyboard("{ArrowRight}");
    expect(radio("On")).toHaveFocus();
    expect(radio("On")).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(radio("Automatic")).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{ArrowLeft}");
    expect(radio("Off")).toHaveFocus();
    expect(radio("Off")).toHaveAttribute("aria-checked", "true");
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "dc09");
    await user.click(within(dialog).getByRole("button", { name: "Add host" }));
    await vi.waitFor(() => expect(m.hostCreate).toHaveBeenCalled());
    expect(m.hostCreate.mock.calls[0]![1].adSet).toBe(false);
  });

  it("Segment opens on the host's own, sets it and clears it with Follow subnet (design §5.2, §6.4)", async () => {
    const user = userEvent.setup();
    m.hostUpdate.mockImplementation(async (id) => hosts.find((h) => h.id === id)!);
    m.hostSetSegment.mockImplementation(async (id, segment) => {
      const next = { ...hosts.find((h) => h.id === id)!, segment };
      hosts = hosts.map((h) => (h.id === id ? next : h));
      return next;
    });
    mount("/e/e1/h/h1");
    const header = await screen.findByRole("region", { name: "Host" });
    const openDialog = async () => {
      await user.click(within(header).getByRole("button", { name: "Edit host" }));
      const dialog = await screen.findByRole("dialog", { name: "Edit host" });
      return { dialog, group: within(dialog).getByRole("radiogroup", { name: "Segment" }) };
    };
    const save = async (dialog: HTMLElement) => {
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
      await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    };
    // No segment of its own: Follow subnet, and saving it unchanged sends no segment.
    let { dialog, group } = await openDialog();
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Follow subnet", "Public", "DMZ", "Internal"]);
    expect(within(group).getByRole("radio", { name: "Follow subnet" })).toHaveAttribute("aria-checked", "true");
    await save(dialog);
    expect(m.hostUpdate).toHaveBeenCalledTimes(1);
    expect(m.hostSetSegment).not.toHaveBeenCalled();
    // DMZ sets it, after the host's own fields.
    ({ dialog, group } = await openDialog());
    await user.click(within(group).getByRole("radio", { name: "DMZ" }));
    await save(dialog);
    expect(m.hostSetSegment).toHaveBeenLastCalledWith("h1", "dmz");
    expect(m.hostUpdate.mock.invocationCallOrder[1]).toBeLessThan(m.hostSetSegment.mock.invocationCallOrder[0]!);
    // It opens on DMZ now, and Follow subnet clears it.
    ({ dialog, group } = await openDialog());
    await vi.waitFor(() => expect(within(group).getByRole("radio", { name: "DMZ" })).toHaveAttribute("aria-checked", "true"));
    await user.click(within(group).getByRole("radio", { name: "Follow subnet" }));
    await save(dialog);
    expect(m.hostSetSegment).toHaveBeenLastCalledWith("h1", null);
    expect(m.hostSetSegment).toHaveBeenCalledTimes(2);
  });

  it("Segment stays open with the error when setting it fails", async () => {
    const user = userEvent.setup();
    m.hostUpdate.mockImplementation(async (id) => hosts.find((h) => h.id === id)!);
    m.hostSetSegment.mockRejectedValue(new Error("Couldn't set the segment"));
    mount("/e/e1/h/h1");
    const header = await screen.findByRole("region", { name: "Host" });
    await user.click(within(header).getByRole("button", { name: "Edit host" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit host" });
    await user.click(within(within(dialog).getByRole("radiogroup", { name: "Segment" })).getByRole("radio", { name: "Internal" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("Couldn't set the segment")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Edit host" })).toBeInTheDocument();
  });

  it("a new host has no Segment: its subnet decides until it exists", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Add host" }));
    const dialog = await screen.findByRole("dialog", { name: "Add host" });
    expect(within(dialog).queryByRole("radiogroup", { name: "Segment" })).not.toBeInTheDocument();
  });

  it("Dual-homed is a switch with its note, and saves", async () => {
    const user = userEvent.setup();
    m.hostCreate.mockImplementation(async (_e, input) => host({ id: "h9", name: input.name }));
    mount();
    await user.click(await screen.findByRole("button", { name: "Add host" }));
    const dialog = await screen.findByRole("dialog", { name: "Add host" });
    const sw = within(dialog).getByRole("switch", { name: "Dual-homed" });
    expect(sw).toHaveAccessibleDescription("Reaches another network. Network marks it as needing a tunnel until you add one.");
    expect(sw).toHaveAttribute("aria-checked", "false");
    await user.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "true");
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "gw01");
    await user.click(within(dialog).getByRole("button", { name: "Add host" }));
    await vi.waitFor(() => expect(m.hostCreate).toHaveBeenCalled());
    expect(m.hostCreate.mock.calls[0]![1].dualHomed).toBe(true);
  });
});
