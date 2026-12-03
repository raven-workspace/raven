import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";
import { api } from "../../lib/api";
import { makeQueryClient } from "../../lib/queryClient";
import type { Engagement } from "../../types/engagement";
import type { Host } from "../../types/host";
import type { Hop, Tunnel } from "../../types/network";

vi.mock("../../lib/api");
const m = vi.mocked(api, true);

const E1: Engagement = {
  id: "e1", name: "Lab A", kind: "lab", client: null, subLabel: null, scopeCidrs: ["10.10.10.0/24"],
  domain: null, startsAt: null, endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active",
  createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const host = (id: string, name: string, ip: string, over: Partial<Host> = {}): Host => ({
  id, engagementId: "e1", name, ip, os: "linux", boardColumn: "initial-foothold", boardManual: false, dualHomed: false,
  boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: "none", createdAt: 1, updatedAt: 1, ...over,
});
const WEB = host("h1", "WEB01", "10.10.10.5", { dualHomed: true });
const DB = host("h2", "DB01", "172.16.5.20");
const FILES = host("h3", "FILES", "10.10.10.9", { dualHomed: true, boardColumn: "information-gathering" });
const hop = (id: string, from: string | null, to: string, via: string, at: number): Hop => ({
  id, engagementId: "e1", fromHostId: from, toHostId: to, via, logEntryId: null, at, updatedAt: at,
});
const TUNNEL: Tunnel = {
  id: "t1", engagementId: "e1", kind: "ligolo", viaHostId: "h1", subnets: ["172.16.5.0/24"], callbackIp: "10.10.14.9",
  status: "up", notes: null, createdAt: 1, updatedAt: 1,
};

function mount({ hosts = [WEB, DB, FILES], hops = [hop("p1", null, "h1", "creds", 1), hop("p2", "h1", "h2", "exploit", 2)], tunnels = [TUNNEL], entry = "/e/e1/s/network" as string | { pathname: string; state: unknown } } = {}) {
  m.engagementGet.mockResolvedValue(E1);
  m.hostsList.mockResolvedValue(hosts);
  m.hopsList.mockResolvedValue(hops);
  m.tunnelsList.mockResolvedValue(tunnels);
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "10.10.14.9", listenerPort: "4444", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
  m.engagementsList.mockResolvedValue([E1]);
  m.engagementsProgress.mockResolvedValue({});
  m.servicesListEngagement.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.logList.mockResolvedValue([]);
  m.notesList.mockResolvedValue([]);
  m.findingsList.mockResolvedValue([]);
});

const section = () => screen.findByRole("region", { name: "Network" });
/** The node for a host: the list item that holds its name link. */
const nodeOf = (el: HTMLElement) => el.closest<HTMLElement>("[data-host-node]")!;

describe("Network section", () => {
  it("pressing 5 opens Network", async () => {
    const user = userEvent.setup();
    mount({ entry: "/e/e1" });
    const nav = await screen.findByRole("navigation", { name: "Engagement" });
    await user.keyboard("5");
    expect(within(nav).getByRole("link", { name: /Network/ })).toHaveAttribute("aria-current", "page");
    expect(await section()).toBeInTheDocument();
  });

  it("draws one map: Kali, then every host in its subnet zone", async () => {
    mount();
    const s = await section();
    const map = await within(s).findByRole("group", { name: "Network map" });
    expect(within(map).getByText("Kali")).toBeInTheDocument();
    expect(within(map).getByText("10.10.14.9")).toBeInTheDocument();
    // WEB01 and FILES share 10.10.10.0/24; DB01 sits in the tunnel's subnet, labelled with its pivot.
    const lab = within(map).getByRole("region", { name: "10.10.10.0/24" });
    expect(lab).toHaveTextContent("2 hosts");
    const behind = within(map).getByRole("region", { name: "172.16.5.0/24" });
    expect(behind).toHaveTextContent("via WEB01");
    const web = within(map).getByRole("link", { name: "WEB01" });
    expect(web).toHaveAttribute("href", "/e/e1/h/h1");
    expect(within(nodeOf(web)).getByRole("button", { name: "via creds" })).toBeInTheDocument();
    expect(within(nodeOf(within(map).getByRole("link", { name: "DB01" }))).getByRole("button", { name: "via exploit" })).toBeInTheDocument();
    // No tray: every host is on the map.
    expect(within(s).queryByRole("region", { name: "Not reached" })).not.toBeInTheDocument();
  });

  it("draws a hop as an edge, and an unrecorded way in dashed", async () => {
    mount({ hops: [hop("p2", "h1", "h2", "exploit", 2)], tunnels: [] });
    const s = await section();
    await within(s).findByRole("group", { name: "Network map" });
    const edge = (id: string) => s.querySelector(`[data-edge="${id}"] path`);
    expect(edge("hop:h2")).toHaveClass("network-map__edge--hop");
    expect(edge("hop:h1")).toHaveClass("network-map__edge--unrecorded");
  });

  it("a tunnel subnet with no hosts yet is still drawn", async () => {
    mount({ tunnels: [{ ...TUNNEL, subnets: ["172.16.5.0/24", "172.16.9.0/24"] }] });
    const s = await section();
    const empty = await within(s).findByRole("region", { name: "172.16.9.0/24" });
    expect(empty).toHaveTextContent("No hosts yet");
    expect(s.querySelector('[data-edge="tunnel:t1:172.16.9.0/24"]')).toBeInTheDocument();
  });

  it("hovering a node lights its way back to Kali and fades the rest", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    await user.hover(nodeOf(await within(s).findByRole("link", { name: "DB01" })));
    const state = (id: string) => s.querySelector(`[data-edge="${id}"]`)!.getAttribute("data-state");
    expect(state("hop:h2")).toBe("lit");
    expect(state("hop:h1")).toBe("lit");
    expect(state("tunnel:t1:172.16.5.0/24")).toBe("lit");
    await user.unhover(nodeOf(within(s).getByRole("link", { name: "DB01" })));
    expect(state("hop:h2")).toBeNull();
  });

  it("the legend names each edge", async () => {
    mount();
    const s = await section();
    const legend = await within(s).findByRole("list", { name: "Legend" });
    expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Hop", "Hop not recorded", "Tunnel"]);
  });

  it("clicking an edge label edits that hop", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    await user.click(await within(s).findByRole("button", { name: "via creds" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit hop" });
    expect(within(dialog).getByLabelText("Via")).toHaveValue("creds");
  });

  it("a tunnel is a badge on its pivot host that edits the tunnel", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    const chip = await within(s).findByRole("button", { name: /Ligolo tunnel/ });
    expect(chip).toHaveTextContent(/Ligolo\s*172\.16\.5\.0\/24\s*up/);
    expect(nodeOf(chip)).toBe(nodeOf(within(s).getByRole("link", { name: "WEB01" })));
    // WEB01 is dual-homed but has its tunnel: no marker on it.
    expect(within(nodeOf(chip)).queryByRole("button", { name: /Needs tunnel/ })).not.toBeInTheDocument();
    await user.click(chip);
    const dialog = await screen.findByRole("dialog", { name: "Edit tunnel" });
    expect(within(dialog).getByLabelText("Subnets")).toHaveValue("172.16.5.0/24");
  });

  it("a down tunnel is warn", async () => {
    mount({ tunnels: [{ ...TUNNEL, status: "down" }] });
    const s = await section();
    const chip = await within(s).findByRole("button", { name: /Ligolo tunnel/ });
    expect(chip.querySelector("[data-variant]")).toHaveAttribute("data-variant", "warn");
  });

  it("a dual-homed host with no tunnel through it needs one; the marker opens Add tunnel for it", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    const files = await within(s).findByRole("link", { name: "FILES" });
    await user.click(within(nodeOf(files)).getByRole("button", { name: /Needs tunnel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Add tunnel" });
    expect(within(dialog).getByRole("combobox", { name: /^Via host/ })).toHaveTextContent("FILES");
  });

  it("a host with no hop yet says so, and its line opens Add hop for it", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    const files = nodeOf(await within(s).findByRole("link", { name: "FILES" }));
    await user.click(within(files).getByRole("button", { name: /No hop yet\s*·?\s*Add hop/ }));
    const dialog = await screen.findByRole("dialog", { name: "Add hop" });
    expect(within(dialog).getByRole("combobox", { name: /^To/ })).toHaveTextContent("FILES");
  });

  it("with no hosts: Kali alone and how the first hop arrives", async () => {
    mount({ hosts: [], hops: [], tunnels: [] });
    const s = await section();
    expect(await within(s).findByText("Your first foothold records your first hop.")).toBeInTheDocument();
    expect(within(s).getByText("Kali")).toBeInTheDocument();
  });

  it("with hosts but no hops: every host in its zone with no hop yet, and no edges", async () => {
    mount({ hops: [], tunnels: [] });
    const s = await section();
    await within(s).findByRole("group", { name: "Network map" });
    expect(within(s).getAllByText("No hop yet")).toHaveLength(3);
    expect(s.querySelector("[data-edge]")).not.toBeInTheDocument();
  });

  it("an unrecorded way in is marked not recorded", async () => {
    mount({ hops: [hop("p2", "h1", "h2", "exploit", 2)], tunnels: [] });
    const s = await section();
    expect(await within(s).findByText("not recorded")).toBeInTheDocument();
  });

  it("arriving with a host to focus marks its node", async () => {
    mount({ entry: { pathname: "/e/e1/s/network", state: { hostId: "h2" } } });
    const s = await section();
    const db = await within(s).findByRole("link", { name: "DB01" });
    await vi.waitFor(() => expect(nodeOf(db)).toHaveAttribute("data-focused"));
    expect(nodeOf(within(s).getByRole("link", { name: "WEB01" }))).not.toHaveAttribute("data-focused");
  });
});
