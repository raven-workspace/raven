import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";
import { api } from "../../lib/api";
import { makeQueryClient } from "../../lib/queryClient";
import type { Engagement } from "../../types/engagement";
import type { Host } from "../../types/host";
import type { Hop, Subnet, Tunnel } from "../../types/network";
import { useMapViewStore } from "../../features/network/useMapViewStore";
import { SHORTCUTS } from "../../lib/shortcuts";
import { usePageShortcutsStore } from "../../ui/pageShortcuts";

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
// WEB01's DMZ and 172.16.5.0/24's Internal, as the path suggests them, are dismissed here; the suggestions have their
// own tests below.
const WEB = host("h1", "WEB01", "10.10.10.5", { dualHomed: true, segmentDismissedAt: 1 });
const DB = host("h2", "DB01", "172.16.5.20");
const FILES = host("h3", "FILES", "10.10.10.9", { dualHomed: true, boardColumn: "information-gathering" });
const hop = (id: string, from: string | null, to: string, via: string, at: number): Hop => ({
  id, engagementId: "e1", fromHostId: from, toHostId: to, via, logEntryId: null, at, updatedAt: at,
});
const TUNNEL: Tunnel = {
  id: "t1", engagementId: "e1", kind: "ligolo", viaHostId: "h1", subnets: ["172.16.5.0/24"], callbackIp: "192.0.2.9",
  status: "up", notes: null, createdAt: 1, updatedAt: 1,
};

const DISMISSED: Subnet = { engagementId: "e1", cidr: "172.16.5.0/24", segment: "none", name: null, nameDismissedAt: null, updatedAt: 1 };

function mount({ hosts = [WEB, DB, FILES], hops = [hop("p1", null, "h1", "creds", 1), hop("p2", "h1", "h2", "exploit", 2)], tunnels = [TUNNEL], subnets = [DISMISSED] as Subnet[], entry = "/e/e1/s/network" as string | { pathname: string; state: unknown } } = {}) {
  m.engagementGet.mockResolvedValue(E1);
  m.hostsList.mockResolvedValue(hosts);
  m.hopsList.mockResolvedValue(hops);
  m.tunnelsList.mockResolvedValue(tunnels);
  m.subnetsList.mockResolvedValue(subnets);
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
  useMapViewStore.setState({ byEngagement: {} });
  vi.resetAllMocks();
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "192.0.2.9", listenerPort: "4444", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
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
    expect(within(map).getByText("192.0.2.9")).toBeInTheDocument();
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
    mount({ tunnels: [{ ...TUNNEL, subnets: ["172.16.5.0/24", "172.16.9.0/24"] }], subnets: [DISMISSED, { ...DISMISSED, cidr: "172.16.9.0/24" }] });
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

describe("Network section: segments (design spec §5.2)", () => {
  const VPN = host("h4", "vpn01", "203.0.113.2", { boardColumn: "information-gathering" });
  const subnet = (cidr: string, segment: Subnet["segment"], name: string | null = null): Subnet => ({ engagementId: "e1", cidr, segment, name, nameDismissedAt: null, updatedAt: 1 });

  it("a public subnet is the Public network, with Kali in it as you; the legend adds its swatch", async () => {
    mount({ hosts: [WEB, VPN], hops: [], tunnels: [] });
    const s = await section();
    const map = await within(s).findByRole("group", { name: "Network map" });
    const pub = within(map).getByRole("region", { name: "Public network" });
    expect(pub).toHaveTextContent("Public network203.0.113.0/24");
    expect(within(map).getByText("you")).toBeInTheDocument();
    // The private subnet has no segment: its own box, with its count.
    expect(within(map).getByRole("region", { name: "10.10.10.0/24" })).toHaveTextContent("1 host");
    const legend = within(s).getByRole("list", { name: "Legend" });
    expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Hop", "Hop not recorded", "Tunnel", "Public"]);
  });

  it("subnets set to one segment nest in its box, each by its name, the box counting them", async () => {
    mount({
      hosts: [WEB, FILES, DB], tunnels: [],
      subnets: [subnet("10.10.10.0/24", "internal", "Servers"), subnet("172.16.5.0/24", "internal")],
    });
    const s = await section();
    const box = await within(s).findByRole("region", { name: "Internal network" });
    expect(box).toHaveTextContent("Internal network2 subnets");
    const map = within(s).getByRole("group", { name: "Network map" });
    expect(within(map).getByRole("region", { name: "Servers" })).toHaveTextContent("Servers10.10.10.0/24");
    expect(within(map).getByRole("region", { name: "172.16.5.0/24" })).toBeInTheDocument();
    expect(within(map).queryByText("you")).not.toBeInTheDocument();
  });

  it("the label menu sets a subnet's segment and keeps its name", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [WEB, FILES], hops: [], tunnels: [], subnets: [subnet("10.10.10.0/24", null, "Servers")] });
    const s = await section();
    await user.click(await within(s).findByRole("button", { name: "Actions for Servers" }));
    const menu = await screen.findByRole("menu", { name: "Actions for Servers" });
    expect(within(menu).getAllByRole("menuitemradio").map((i) => [i.textContent, i.getAttribute("aria-checked")])).toEqual([
      ["Public", "false"], ["DMZ", "false"], ["Internal", "false"], ["No segment", "true"],
    ]);
    await user.click(within(menu).getByRole("menuitemradio", { name: "DMZ" }));
    expect(m.subnetSet).toHaveBeenCalledWith("e1", "10.10.10.0/24", { segment: "dmz", name: "Servers" });
  });

  it("a public subnet's menu has no No segment: Public is its own until another is set", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [VPN], hops: [], tunnels: [], subnets: [subnet("203.0.113.0/24", "dmz")] });
    const s = await section();
    await user.click(await within(s).findByRole("button", { name: "Actions for 203.0.113.0/24" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitemradio").map((i) => i.textContent)).toEqual(["Public", "DMZ", "Internal"]);
    // Back to Public: the stored segment clears, and the rule makes it Public.
    await user.click(within(menu).getByRole("menuitemradio", { name: "Public" }));
    expect(m.subnetSet).toHaveBeenCalledWith("e1", "203.0.113.0/24", { segment: null, name: null });
  });

  it("under a labelled wider range, No segment stores none, which clears the range's segment; Rename keeps it inherited", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [WEB], hops: [], tunnels: [], subnets: [subnet("10.10.0.0/16", "internal")] });
    const s = await section();
    expect(await within(s).findByRole("region", { name: "Internal network" })).toHaveTextContent("Internal network10.10.10.0/24");
    await user.click(within(s).getByRole("button", { name: "Actions for 10.10.10.0/24" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "No segment" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "10.10.10.0/24", { segment: "none", name: null });
    // Rename writes the subnet's own row, so the segment still follows the /16.
    await user.click(within(s).getByRole("button", { name: "Actions for 10.10.10.0/24" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    await user.keyboard("Servers{Enter}");
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "10.10.10.0/24", { segment: null, name: "Servers" });
  });

  it("a subnet stored as none has no segment though a wider range has one; a public one is Public again", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    mount({
      hosts: [WEB, VPN], hops: [], tunnels: [],
      subnets: [subnet("10.10.0.0/16", "internal"), subnet("10.10.10.0/24", "none"), subnet("203.0.0.0/16", "dmz")],
    });
    const s = await section();
    const map = await within(s).findByRole("group", { name: "Network map" });
    expect(await within(map).findByRole("region", { name: "10.10.10.0/24" })).toHaveTextContent("1 host");
    expect(within(map).getByRole("region", { name: "DMZ" })).toHaveTextContent("DMZ203.0.113.0/24");
    await user.click(within(s).getByRole("button", { name: "Actions for 203.0.113.0/24" }));
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "Public" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "203.0.113.0/24", { segment: "none", name: null });
  });

  it("Rename… names the subnet in place: ↵ keeps it, Esc puts it back", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [WEB], hops: [], tunnels: [] });
    const s = await section();
    await user.click(await within(s).findByRole("button", { name: "Actions for 10.10.10.0/24" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    const field = within(s).getByRole("textbox", { name: "Name for 10.10.10.0/24" });
    expect(field).toHaveFocus();
    await user.keyboard("Servers{Escape}");
    expect(m.subnetSet).not.toHaveBeenCalled();
    await user.click(within(s).getByRole("button", { name: "Actions for 10.10.10.0/24" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    await user.keyboard("Servers{Enter}");
    expect(m.subnetSet).toHaveBeenCalledWith("e1", "10.10.10.0/24", { segment: null, name: "Servers" });
  });

  it("a host set to a segment on its own leaves its subnet's box; the subnet counts the hosts left", async () => {
    mount({ hosts: [{ ...WEB, segment: "dmz" }, FILES], hops: [], tunnels: [] });
    const s = await section();
    const dmz = await within(s).findByRole("region", { name: "DMZ" });
    expect(dmz).toHaveTextContent("DMZ10.10.10.0/24");
    expect(within(dmz).queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    expect(within(s).getByRole("region", { name: "10.10.10.0/24" })).toHaveTextContent("1 host");
  });

  it("a host's published address follows its IP, faint, and its tooltip says Published as", async () => {
    mount({ hosts: [{ ...WEB, publishedIp: "203.0.113.10" }, FILES], hops: [], tunnels: [] });
    const s = await section();
    const web = nodeOf(await within(s).findByRole("link", { name: "WEB01" }));
    // The dot between them is drawn, not read; a screen reader hears "published as" instead, hidden from sight.
    const ip = web.querySelector<HTMLElement>(".map-node__ip")!;
    const read = ip.cloneNode(true) as HTMLElement;
    read.querySelectorAll("[aria-hidden]").forEach((el) => el.remove());
    expect(read.textContent).toBe("10.10.10.5 published as 203.0.113.10");
    expect(within(ip).getByText(/published as/)).toHaveClass("map-node__sr-only");
    const published = ip.querySelector<HTMLElement>(".map-node__published")!;
    // One without a published address shows its IP alone.
    const files = nodeOf(within(s).getByRole("link", { name: "FILES" }));
    expect(files.querySelector(".map-node__ip")).toHaveTextContent(/^10\.10\.10\.9$/);
    await userEvent.hover(published);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Published as 203.0.113.10");
  });
});

describe("Network section: segment suggestions (design spec §5.2)", () => {
  const OPEN_WEB = { ...WEB, segmentDismissedAt: null };
  const SERVERS: Subnet = { engagementId: "e1", cidr: "172.16.9.0/24", segment: "internal", name: "Servers", nameDismissedAt: null, updatedAt: 1 };
  const twoBehind = { ...TUNNEL, subnets: ["172.16.5.0/24", "172.16.9.0/24"] };

  it("a subnet that answers only through a pivot sits in the Internal network, suggested, its count apart", async () => {
    mount({ hosts: [OPEN_WEB, DB, FILES], tunnels: [twoBehind], subnets: [SERVERS] });
    const s = await section();
    const box = await within(s).findByRole("region", { name: "Internal network" });
    const meta = box.querySelector<HTMLElement>(".map-zone__meta")!;
    expect(meta).toHaveTextContent("1 subnet·, 1 suggested");
    const read = meta.cloneNode(true) as HTMLElement;
    read.querySelectorAll("[aria-hidden]").forEach((el) => el.remove());
    expect(read.textContent).toBe("1 subnet, 1 suggested");
    const zone = within(s).getByRole("region", { name: "172.16.5.0/24" });
    expect(zone).toHaveAttribute("data-suggested");
    expect(zone).toHaveTextContent("Suggested: Internal");
    expect(zone).toHaveTextContent("only via WEB01");
    // Accept or Dismiss first: the subnet's menu comes back once it is settled.
    expect(within(zone).queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    expect(within(s).getByRole("region", { name: "Servers" })).not.toHaveAttribute("data-suggested");
  });

  it("the reason's tooltip lists the evidence, which a screen reader hears from the reason", async () => {
    mount({ hosts: [WEB, DB, FILES], subnets: [] });
    const s = await section();
    await within(s).findByRole("region", { name: "Internal network" });
    const why = s.querySelector<HTMLElement>(".map-zone__why")!;
    expect(why.firstChild?.textContent).toBe("only via WEB01");
    expect(within(why).getByText(/^\. Evidence:/)).toHaveClass("map-zone__sr-only");
    await userEvent.hover(why);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Evidence: no host here answers from Kali; Ligolo tunnel through WEB01; hop into DB01 from WEB01",
    );
  });

  it("the reason takes keyboard focus, which opens its evidence", async () => {
    const user = userEvent.setup();
    mount({ hosts: [WEB, DB, FILES], subnets: [] });
    const s = await section();
    await within(s).findByRole("region", { name: "Internal network" });
    const why = s.querySelector<HTMLElement>(".map-zone__why")!;
    expect(why).toHaveAttribute("tabindex", "0");
    // Tab from the map itself, the chip being no stop.
    within(s).getByRole("group", { name: "Network map" }).focus();
    for (let i = 0; i < 50 && document.activeElement !== why; i++) await user.tab();
    expect(why).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Evidence: no host here answers from Kali/);
  });

  it("Accept sets the suggested segment and keeps the subnet's name; Dismiss stores none", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [OPEN_WEB, DB, FILES], subnets: [DISMISSED_NONE("172.16.5.0/24", "Workstations")] });
    const s = await section();
    // Alone in its segment, it is the segment's box.
    const zone = await within(s).findByRole("region", { name: "Internal network" });
    expect(zone).toHaveTextContent(/^Internal networkWorkstations172\.16\.5\.0\/24Suggested: Internal/);
    await user.click(within(zone).getByRole("button", { name: "Accept Internal for Workstations" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: "internal", name: "Workstations" });
    await user.click(within(zone).getByRole("button", { name: "Dismiss suggestion" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: "none", name: "Workstations" });
  });

  it("Accept brings the subnet's label menu back once the segment is set", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockImplementation(async () => {
      m.subnetsList.mockResolvedValue([{ ...DISMISSED, segment: "internal" }]);
      return null;
    });
    mount({ hosts: [OPEN_WEB, DB, FILES], subnets: [] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "Internal network" });
    expect(within(zone).queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    await user.click(within(zone).getByRole("button", { name: "Accept Internal for 172.16.5.0/24" }));
    expect(await within(s).findByRole("button", { name: "Actions for 172.16.5.0/24" })).toBeInTheDocument();
    expect(within(s).queryByText("Suggested: Internal")).not.toBeInTheDocument();
  });

  it("a part's box (a host set to a segment on its own) has no label menu", async () => {
    mount({ hosts: [{ ...OPEN_WEB, segment: "dmz" }, DB, FILES] });
    const s = await section();
    const dmz = await within(s).findByRole("region", { name: "DMZ" });
    expect(dmz).toHaveTextContent("DMZ10.10.10.0/24");
    expect(dmz).not.toHaveAttribute("data-suggested");
    expect(within(dmz).queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it("a dismissed subnet stays out of every segment, its menu back", async () => {
    mount({ hosts: [WEB, DB, FILES] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "172.16.5.0/24" });
    expect(zone).not.toHaveAttribute("data-suggested");
    expect(zone).toHaveTextContent("via WEB01");
    expect(within(zone).getByRole("button", { name: "Actions for 172.16.5.0/24" })).toBeInTheDocument();
  });

  it("No segment from the menu stores none, as Dismiss does, so the path's suggestion doesn't come back (RAV-314)", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    // Set to Internal by hand, on the subnet the path would suggest Internal.
    mount({ hosts: [WEB, DB, FILES], subnets: [{ ...DISMISSED, segment: "internal" }] });
    const s = await section();
    const box = await within(s).findByRole("region", { name: "Internal network" });
    await user.click(within(box).getByRole("button", { name: "Actions for 172.16.5.0/24" }));
    m.subnetsList.mockResolvedValue([DISMISSED]);
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "No segment" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: "none", name: null });
    const zone = await within(s).findByRole("region", { name: "172.16.5.0/24" });
    expect(zone).not.toHaveAttribute("data-suggested");
    expect(zone).not.toHaveTextContent("Suggested");
    expect(within(s).queryByRole("region", { name: "Internal network" })).not.toBeInTheDocument();
  });

  it("Internal picked from the menu replaces a stored none", async () => {
    const user = userEvent.setup();
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [WEB, DB, FILES] });
    const s = await section();
    await user.click(await within(s).findByRole("button", { name: "Actions for 172.16.5.0/24" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitemradio", { name: "No segment" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(menu).getByRole("menuitemradio", { name: "Internal" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: "internal", name: null });
  });

  it("the pivot is suggested DMZ on its own: Accept sets the host's segment, Dismiss keeps it out", async () => {
    const user = userEvent.setup();
    m.hostSetSegment.mockResolvedValue({ ...OPEN_WEB, segment: "dmz" });
    m.hostDismissSegment.mockResolvedValue({ ...OPEN_WEB, segmentDismissedAt: 2 });
    mount({ hosts: [OPEN_WEB, DB, FILES] });
    const s = await section();
    const dmz = await within(s).findByRole("region", { name: "DMZ" });
    expect(dmz).toHaveTextContent("DMZ10.10.10.0/24");
    expect(dmz).toHaveTextContent("Suggested: DMZ");
    expect(dmz).toHaveTextContent("only way into 172.16.5.0/24");
    const web = nodeOf(within(s).getByRole("link", { name: "WEB01" }));
    expect(web.style.left).not.toBe("");
    await user.click(within(dmz).getByRole("button", { name: "Accept DMZ for 10.10.10.0/24" }));
    expect(m.hostSetSegment).toHaveBeenLastCalledWith("h1", "dmz");
    await user.click(within(dmz).getByRole("button", { name: "Dismiss suggestion" }));
    expect(m.hostDismissSegment).toHaveBeenLastCalledWith("h1");
  });
});

describe("Network section: the DMZ from NAT (design spec §5.2, source 3)", () => {
  // Synthetic: a documentation-range public address, and an `ip a` logged in a shell on the host.
  const EDGE = host("h9", "web-ext01", "203.0.113.10");
  const IP_A = "2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500\n    inet 172.20.10.10/24 brd 172.20.10.255 scope global eth0";
  const ENTRY = {
    id: "l1", engagementId: "e1", kind: "command" as const, title: "ip a", titleEdited: false, ranOn: "web-ext01", hostIds: ["h9"],
    observations: null, returnedNothing: false, private: false, content: { kind: "command" as const, blocks: [{ command: "ip a", output: IP_A }] },
    at: 1, createdAt: 1, updatedAt: 1,
  };

  it("sits in its private subnet, suggested DMZ with its published address; Accept moves it there as one change", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([ENTRY]);
    m.natAccept.mockResolvedValue(null);
    mount({ hosts: [EDGE], hops: [hop("p1", null, "h9", "creds", 1)], tunnels: [], subnets: [] });
    const s = await section();
    const dmz = await within(s).findByRole("region", { name: "DMZ" });
    expect(dmz).toHaveTextContent("DMZ172.20.10.0/24");
    expect(dmz).toHaveTextContent("Suggested: DMZ");
    expect(dmz).toHaveTextContent("published as 203.0.113.10");
    // Nodes are drawn over the boxes, not inside them; the layout's own tests place it in the subnet.
    expect(within(s).getByRole("link", { name: "web-ext01" })).toBeInTheDocument();
    expect(within(s).queryByRole("region", { name: "Public network" })).not.toBeInTheDocument();
    await user.click(within(dmz).getByRole("button", { name: "Accept DMZ for 172.20.10.0/24" }));
    expect(m.natAccept).toHaveBeenLastCalledWith("e1", "172.20.10.0/24", null, [{ hostId: "h9", ip: "172.20.10.10", publishedIp: "203.0.113.10" }]);
    expect(m.subnetSet).not.toHaveBeenCalled();
    expect(m.hostSetSegment).not.toHaveBeenCalled();
  });

  it("Dismiss keeps the private subnet out of every segment, and the host stays where it was", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([ENTRY]);
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [EDGE], hops: [hop("p1", null, "h9", "creds", 1)], tunnels: [], subnets: [] });
    const s = await section();
    const dmz = await within(s).findByRole("region", { name: "DMZ" });
    await user.click(within(dmz).getByRole("button", { name: "Dismiss suggestion" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.20.10.0/24", { segment: "none", name: null });
    expect(m.natAccept).not.toHaveBeenCalled();
  });

  // As the `segments-nat` audit fixture: web-ext01 is also the Ligolo pivot into 10.0.10.0/24, so the path would suggest
  // it DMZ on its own; NAT's suggestion replaces that one.
  const PIVOT = { ...EDGE, dualHomed: true };
  const INSIDE = host("h10", "files01", "10.0.10.12");
  const PIVOT_HOPS = [hop("p1", null, "h9", "creds", 1), hop("p2", "h9", "h10", "smb", 2)];
  const PIVOT_TUNNEL: Tunnel = { ...TUNNEL, viaHostId: "h9", subnets: ["10.0.10.0/24"] };
  const PIVOT_ENTRY = {
    ...ENTRY,
    content: { kind: "command" as const, blocks: [{ command: "ip a", output: `${IP_A}\n3: eth1: <BROADCAST,UP> mtu 1500\n    inet 10.0.10.2/24 scope global eth1` }] },
  };

  it("Dismiss on a suggestion that replaced the pivot's own also dismisses the pivot, so neither comes back", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([PIVOT_ENTRY]);
    m.subnetSet.mockResolvedValue(null);
    m.hostDismissSegment.mockResolvedValue({ ...PIVOT, segmentDismissedAt: 2 });
    mount({ hosts: [PIVOT, INSIDE], hops: PIVOT_HOPS, tunnels: [PIVOT_TUNNEL], subnets: [DISMISSED_NONE("10.0.10.0/24", "Servers")] });
    const s = await section();
    const dmz = await within(s).findByRole("region", { name: "DMZ" });
    expect(dmz).toHaveTextContent("DMZ172.20.10.0/24");
    await user.click(within(dmz).getByRole("button", { name: "Dismiss suggestion" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.20.10.0/24", { segment: "none", name: null });
    expect(m.hostDismissSegment).toHaveBeenLastCalledWith("h9");
  });

  it("once both are dismissed, the pivot gets no suggestion from the path either", async () => {
    m.logList.mockResolvedValue([PIVOT_ENTRY]);
    mount({
      hosts: [{ ...PIVOT, segmentDismissedAt: 2 }, INSIDE], hops: PIVOT_HOPS, tunnels: [PIVOT_TUNNEL],
      subnets: [{ ...DISMISSED, cidr: "172.20.10.0/24" }, { ...DISMISSED, cidr: "10.0.10.0/24" }],
    });
    const s = await section();
    await within(s).findByRole("region", { name: "Public network" });
    expect(within(s).queryByRole("region", { name: "DMZ" })).not.toBeInTheDocument();
    expect(s.querySelector("[data-suggested]")).toBeNull();
  });

  it("once dismissed, nothing is suggested and the host is Public on its own address", async () => {
    m.logList.mockResolvedValue([ENTRY]);
    mount({ hosts: [EDGE], hops: [hop("p1", null, "h9", "creds", 1)], tunnels: [], subnets: [{ ...DISMISSED, cidr: "172.20.10.0/24" }] });
    const s = await section();
    expect(await within(s).findByRole("region", { name: "Public network" })).toHaveTextContent("203.0.113.0/24");
    expect(within(s).queryByRole("region", { name: "DMZ" })).not.toBeInTheDocument();
    expect(s.querySelector("[data-suggested]")).toBeNull();
  });
});

describe("Network section: names and segments from AD sites (design spec §5.2, source 4)", () => {
  // Synthetic ldapsearch output for the Configuration partition's Subnets container, logged from a shell on a DC.
  const SITES = "CN=Subnets,CN=Sites,CN=Configuration,DC=example,DC=test";
  const ldif = (...objects: [string, string][]) =>
    objects.map(([cidr, description]) => `dn: CN=${cidr},${SITES}\nobjectClass: subnet\ncn: ${cidr}\ndescription: ${description}`).join("\n\n");
  const entry = (output: string) => ({
    id: "l-ad", engagementId: "e1", kind: "command" as const, title: "ldapsearch", titleEdited: false, ranOn: "DB01", hostIds: ["h2"],
    observations: null, returnedNothing: false, private: false, content: { kind: "command" as const, blocks: [{ command: "ldapsearch", output }] },
    at: 1, createdAt: 1, updatedAt: 1,
  });
  // DB01's subnet reached straight from Kali: nothing from the path to settle it.
  const reach = { hosts: [DB], hops: [hop("p1", null, "h2", "creds", 1)], tunnels: [] as Tunnel[] };

  it("a name alone shows faint where the subnet's name goes: Accept sets the name, keeping the segment", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([entry(ldif(["172.16.5.0/24", "Servers"]))]);
    m.subnetSet.mockResolvedValue(null);
    mount({ ...reach, subnets: [] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "172.16.5.0/24" });
    expect(zone).not.toHaveAttribute("data-suggested");
    expect(within(zone).getByText("Servers")).toHaveClass("map-zone__meta");
    expect(zone).toHaveTextContent("from AD sites");
    expect(zone).not.toHaveTextContent("Suggested:");
    expect(within(zone).queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    await user.hover(zone.querySelector<HTMLElement>(".map-zone__why")!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent('Evidence: AD subnet 172.16.5.0/24, description "Servers"');
    await user.click(within(zone).getByRole("button", { name: "Accept name Servers for 172.16.5.0/24" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: null, name: "Servers" });
  });

  it("Dismiss on a name alone dismisses the name and sets no segment", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([entry(ldif(["172.16.5.0/24", "Servers"]))]);
    m.subnetDismissName.mockResolvedValue({ ...DISMISSED, segment: null, nameDismissedAt: 2 });
    mount({ ...reach, subnets: [] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "172.16.5.0/24" });
    await user.click(within(zone).getByRole("button", { name: "Dismiss suggestion" }));
    expect(m.subnetDismissName).toHaveBeenLastCalledWith("e1", "172.16.5.0/24");
    expect(m.subnetSet).not.toHaveBeenCalled();
  });

  it("once its name is dismissed, nothing is suggested and the menu is back", async () => {
    m.logList.mockResolvedValue([entry(ldif(["172.16.5.0/24", "Servers"]))]);
    mount({ ...reach, subnets: [{ ...DISMISSED, segment: null, nameDismissedAt: 2 }] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "172.16.5.0/24" });
    expect(zone).not.toHaveTextContent("Servers");
    expect(within(zone).getByRole("button", { name: "Actions for 172.16.5.0/24" })).toBeInTheDocument();
  });

  it("a name and a segment: one Accept sets both; Dismiss stores none and dismisses the name", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([entry(ldif(["172.16.5.0/24", "Internal servers"]))]);
    m.subnetSet.mockResolvedValue(null);
    m.subnetDismissName.mockResolvedValue({ ...DISMISSED, nameDismissedAt: 2 });
    mount({ ...reach, subnets: [] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "Internal network" });
    expect(zone).toHaveAttribute("data-suggested");
    expect(zone).toHaveTextContent(/^Internal networkInternal servers172\.16\.5\.0\/24Suggested: Internalfrom AD sites/);
    await user.click(within(zone).getByRole("button", { name: "Accept Internal and name Internal servers for 172.16.5.0/24" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: "internal", name: "Internal servers" });
    await user.click(within(zone).getByRole("button", { name: "Dismiss suggestion" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: "none", name: null });
    expect(m.subnetDismissName).toHaveBeenLastCalledWith("e1", "172.16.5.0/24");
  });

  it("where the path suggests the segment, its Accept sets AD's name with it", async () => {
    const user = userEvent.setup();
    m.logList.mockResolvedValue([entry(ldif(["172.16.5.0/24", "Workstations"]))]);
    m.subnetSet.mockResolvedValue(null);
    mount({ hosts: [WEB, DB, FILES], subnets: [] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "Internal network" });
    expect(zone).toHaveTextContent("only via WEB01");
    await user.click(within(zone).getByRole("button", { name: "Accept Internal and name Workstations for 172.16.5.0/24" }));
    expect(m.subnetSet).toHaveBeenLastCalledWith("e1", "172.16.5.0/24", { segment: "internal", name: "Workstations" });
  });

  it("a description is shown as text, never as markup", async () => {
    m.logList.mockResolvedValue([entry(ldif(["172.16.5.0/24", "<img src=x onerror=alert(1)>"]))]);
    mount({ ...reach, subnets: [] });
    const s = await section();
    const zone = await within(s).findByRole("region", { name: "172.16.5.0/24" });
    expect(within(zone).getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(zone.querySelector("img")).toBeNull();
  });
});

/** A subnet with no segment and a name (the row a name alone keeps). */
function DISMISSED_NONE(cidr: string, name: string): Subnet {
  return { engagementId: "e1", cidr, segment: null, name, nameDismissedAt: null, updatedAt: 1 };
}

describe("Network section: pan and zoom (design spec §5.2)", () => {
  const world = (s: HTMLElement) => s.querySelector<HTMLElement>(".network-map__world")!.style.transform;
  const level = (s: HTMLElement) => within(within(s).getByRole("toolbar", { name: "Zoom" })).getByRole("button", { name: /^Zoom to 100%/ });

  it("the zoom overlay: Zoom out, the level (100%), Zoom in, Zoom to fit", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    const zoom = await within(s).findByRole("toolbar", { name: "Zoom" });
    expect(within(zoom).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Zoom out", "Zoom to 100% (now 100%)", "Zoom in", "Zoom to fit",
    ]);
    await user.click(within(zoom).getByRole("button", { name: "Zoom in" }));
    expect(level(s)).toHaveTextContent("125%");
    await user.click(within(zoom).getByRole("button", { name: "Zoom in" }));
    expect(level(s)).toHaveTextContent("150%");
    await user.click(level(s));
    expect(level(s)).toHaveTextContent("100%");
    await user.click(within(zoom).getByRole("button", { name: "Zoom out" }));
    expect(level(s)).toHaveTextContent("80%");
  });

  it("the keys step the zoom, set 100%, and are listed in the Shortcuts popover's page group", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    await within(s).findByRole("toolbar", { name: "Zoom" });
    await user.keyboard("{Meta>}={/Meta}");
    expect(level(s)).toHaveTextContent("125%");
    await user.keyboard("{Meta>}-{/Meta}{Meta>}-{/Meta}");
    expect(level(s)).toHaveTextContent("80%");
    await user.keyboard("{Meta>}0{/Meta}");
    expect(level(s)).toHaveTextContent("100%");
    // The page group of the Shortcuts popover.
    expect(usePageShortcutsStore.getState().page).toMatchObject({
      title: "Network",
      hints: expect.arrayContaining([expect.objectContaining({ keys: SHORTCUTS.zoomIn }), expect.objectContaining({ keys: SHORTCUTS.zoomToFit })]),
    });
  });

  it("⇧1 fits, never past 100%", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON: () => ({}) });
    try {
      const user = userEvent.setup();
      mount();
      const s = await section();
      await within(s).findByRole("toolbar", { name: "Zoom" });
      const fitted = level(s).textContent;
      expect(parseInt(fitted!)).toBeLessThanOrEqual(100);
      await user.click(within(s).getByRole("button", { name: "Zoom in" }));
      expect(level(s).textContent).not.toBe(fitted);
      fireEvent.keyDown(document.body, { key: "!", code: "Digit1", shiftKey: true });
      expect(level(s)).toHaveTextContent(fitted!);
      await user.click(within(s).getByRole("button", { name: "Zoom in" }));
      await user.click(within(s).getByRole("button", { name: "Zoom to fit" }));
      expect(level(s)).toHaveTextContent(fitted!);
    } finally {
      rect.mockRestore();
    }
  });

  it("⇧1 and ⌘0 never fire from a text field", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    await user.click(await within(s).findByRole("button", { name: "Zoom in" }));
    await user.click(within(s).getByRole("button", { name: "Actions for 10.10.10.0/24" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    const field = within(s).getByRole("textbox", { name: "Name for 10.10.10.0/24" });
    fireEvent.keyDown(field, { key: "!", code: "Digit1", shiftKey: true });
    await user.keyboard("{Meta>}0{/Meta}");
    expect(level(s)).toHaveTextContent("125%");
  });

  it("the wheel pans, ⇧ + wheel sideways, and Ctrl + wheel (a pinch) zooms", async () => {
    mount();
    const s = await section();
    await within(s).findByRole("group", { name: "Network map" });
    fireEvent.wheel(s, { deltaX: 10, deltaY: 30 });
    expect(world(s)).toBe("translate(-10px, -30px) scale(1)");
    fireEvent.wheel(s, { deltaY: 20, shiftKey: true });
    expect(world(s)).toBe("translate(-30px, -30px) scale(1)");
    fireEvent.wheel(s, { deltaY: -20, ctrlKey: true });
    expect(level(s)).toHaveTextContent("122%");
  });

  it("with the map focused, the arrow keys pan 48px", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    const map = await within(s).findByRole("group", { name: "Network map" });
    map.focus();
    await user.keyboard("{ArrowLeft}{ArrowUp}{ArrowUp}");
    expect(world(s)).toBe("translate(48px, 96px) scale(1)");
    await user.keyboard("{ArrowRight}");
    expect(world(s)).toBe("translate(0px, 96px) scale(1)");
  });

  it("dragging empty map pans; a drag that starts on a node does not", async () => {
    mount();
    const s = await section();
    const map = await within(s).findByRole("group", { name: "Network map" });
    fireEvent.pointerDown(map, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(map, { pointerId: 1, clientX: 140, clientY: 90 });
    fireEvent.pointerUp(map, { pointerId: 1, clientX: 140, clientY: 90 });
    expect(world(s)).toBe("translate(40px, -10px) scale(1)");
    const web = within(map).getByRole("link", { name: "WEB01" });
    fireEvent.pointerDown(web, { button: 0, pointerId: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(map, { pointerId: 2, clientX: 200, clientY: 200 });
    expect(world(s)).toBe("translate(40px, -10px) scale(1)");
  });

  it("pressing empty map focuses it, so the arrow keys pan straight away", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    const map = await within(s).findByRole("group", { name: "Network map" });
    fireEvent.pointerDown(map, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(map, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(map).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(world(s)).toBe("translate(48px, 0px) scale(1)");
  });

  it("Space over the map stays a focused button's: it activates, and no drag starts", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    const map = await within(s).findByRole("group", { name: "Network map" });
    fireEvent.pointerEnter(map);
    within(s).getByRole("button", { name: "Zoom in" }).focus();
    await user.keyboard(" ");
    expect(level(s)).toHaveTextContent("125%");
    expect(map).not.toHaveAttribute("data-space");
    // With focus on the map, Space is the pan key.
    map.focus();
    await user.keyboard("[Space>]");
    expect(map).toHaveAttribute("data-space");
    await user.keyboard("[/Space]");
    expect(map).not.toHaveAttribute("data-space");
  });

  it("a pinch never zooms the map behind a dialog", async () => {
    const user = userEvent.setup();
    mount();
    const s = await section();
    await within(s).findByRole("group", { name: "Network map" });
    const pinch = (scale: number) => {
      const e = new Event("gesturechange", { cancelable: true });
      Object.assign(e, { scale, clientX: 0, clientY: 0 });
      act(() => {
        s.dispatchEvent(e);
      });
      return e;
    };
    s.dispatchEvent(new Event("gesturestart", { cancelable: true }));
    expect(pinch(1.5).defaultPrevented).toBe(true);
    expect(level(s)).toHaveTextContent("150%");
    await user.click(within(s).getByRole("button", { name: "Add hop" }));
    await screen.findByRole("dialog", { name: "Add hop" });
    s.dispatchEvent(new Event("gesturestart", { cancelable: true }));
    expect(pinch(0.5).defaultPrevented).toBe(true);
    // The modal hides the toolbar from the accessibility tree.
    expect(s.querySelector(".network-map__level")).toHaveTextContent("150%");
  });

  it("a link in centres the host's node once it is measured, and keeps that view", async () => {
    // A pane and a ResizeObserver that report sizes when the test says so.
    const observers: { cb: ResizeObserverCallback; els: Set<Element> }[] = [];
    const report = (el: Element, entries: ResizeObserverEntry[]) => observers.find((o) => o.els.has(el))!.cb(entries, {} as ResizeObserver);
    const RO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      els = new Set<Element>();
      constructor(cb: ResizeObserverCallback) {
        observers.push({ cb, els: this.els });
      }
      observe(el: Element) {
        this.els.add(el);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, toJSON: () => ({}) });
    try {
      mount({ entry: { pathname: "/e/e1/s/network", state: { hostId: "h2" } } });
      const s = await section();
      const db = nodeOf(await within(s).findByRole("link", { name: "DB01" }));
      // The map is drawn, but DB01 isn't measured yet: nothing is centred or kept.
      expect(useMapViewStore.getState().byEngagement.e1).toBeUndefined();
      Object.defineProperty(db, "offsetHeight", { configurable: true, value: 100 });
      act(() => report(db, [{ target: db, contentRect: { width: 256, height: 100 } } as unknown as ResizeObserverEntry]));
      await vi.waitFor(() => expect(useMapViewStore.getState().byEngagement.e1).toBeDefined());
      // The node's middle, not its top edge, sits at the pane's centre.
      const v = useMapViewStore.getState().byEngagement.e1!;
      const left = parseFloat(db.style.left);
      const top = parseFloat(db.style.top);
      expect(v.x + (left + 128) * v.scale).toBeCloseTo(500, 0);
      expect(v.y + (top + 50) * v.scale).toBeCloseTo(400, 0);
    } finally {
      rect.mockRestore();
      globalThis.ResizeObserver = RO;
    }
  });

  it("the view is kept per engagement", async () => {
    const user = userEvent.setup();
    const first = mount();
    const s = await section();
    await user.click(await within(s).findByRole("button", { name: "Zoom in" }));
    first.unmount();
    mount();
    expect(level(await section())).toHaveTextContent("125%");
    expect(JSON.parse(localStorage.getItem("raven.network.view")!).state.byEngagement.e1.scale).toBe(1.25);
  });

  it("with no hosts there is nothing to zoom: no overlay", async () => {
    mount({ hosts: [], hops: [], tunnels: [] });
    const s = await section();
    await within(s).findByText("Your first foothold records your first hop.");
    expect(within(s).queryByRole("toolbar", { name: "Zoom" })).not.toBeInTheDocument();
  });
});
