import type { Host } from "../types/host";
import type { LogEntry } from "../types/log";
import type { Hop, Subnet, Tunnel } from "../types/network";
import type { Settings } from "../types/settings";
import { AUDIT_IDS, AUDIT_NOW } from "./fixtures";

/*
 * The exam sim as the "Network" artboard draws it (design §5.2), served in place of the exam engagement's own hosts,
 * hops and tunnels when the audit opens with `?network=exam-sim`: three standalones on the exam subnet, and an AD set
 * whose one external host (dual-homed, Ligolo up) leads to an internal subnet listed up front. The names and
 * addresses are the artboard's own synthetic ones, kept so the screenshot compares like for like; 10.10.11.x and
 * 172.16.20.x are lab-style ranges, not documentation ranges. Only the callback, 192.0.2.10, is a documentation address.
 */

const E = AUDIT_IDS.examEngagement;
const MIN = 60_000;
const ago = (min: number) => AUDIT_NOW - min * MIN;

const host = (id: string, name: string, ip: string, over: Partial<Host> = {}): Host => ({
  id, engagementId: E, name, ip, os: "linux", boardColumn: "information-gathering", boardManual: false, access: "none",
  createdAt: ago(240), updatedAt: ago(60), dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, ...over,
});

const hosts: Host[] = [
  host("h-net-forge", "forge", "10.10.11.42", { boardColumn: "privilege-escalation", access: "user" }),
  host("h-net-web02", "web02", "10.10.11.51", { boardColumn: "initial-foothold", access: "user" }),
  host("h-net-db01", "db01", "10.10.11.60"),
  // The AD set's external host is the DMZ on its own, and its internal subnet the Internal network: the "Network"
  // artboard draws both as accepted (design spec §5.2, Segment suggestions).
  host("h-net-sql", "sql-reporting-prod-replica-02", "10.10.11.75", { os: "windows", dualHomed: true, adSet: true, adSetEffective: true, segment: "dmz" }),
  host("h-net-dc01", "dc01", "172.16.20.10", { os: "windows", adSet: true, adSetEffective: true }),
  host("h-net-app02", "app02", "172.16.20.12", { os: "windows", adSet: true, adSetEffective: true }),
];

const hop = (id: string, to: string, via: string, min: number): Hop => ({
  id, engagementId: E, fromHostId: null, toHostId: to, via, logEntryId: null, at: ago(min), updatedAt: ago(min),
});

const hops: Hop[] = [
  hop("hp-net-1", "h-net-web02", "plugin upload, shell as www-data", 150),
  hop("hp-net-2", "h-net-forge", "SSRF, then a reverse shell", 120),
  hop("hp-net-3", "h-net-sql", "WinRM as reporting", 90),
];

const tunnels: Tunnel[] = [
  {
    id: "t-net-ligolo", engagementId: E, kind: "ligolo", viaHostId: "h-net-sql", subnets: ["172.16.20.0/24"], callbackIp: "192.0.2.10",
    status: "up", notes: null, createdAt: ago(80), updatedAt: ago(80),
  },
];

const subnets: Subnet[] = [{ engagementId: E, cidr: "172.16.20.0/24", segment: "internal", name: null, nameDismissedAt: null, updatedAt: ago(80) }];

interface NetworkDb { hosts: Host[]; hops: Hop[]; tunnels: Tunnel[]; subnets: Subnet[]; settings: Settings; log: LogEntry[] }

/** `db` with one engagement's hosts, hops, tunnels and subnets swapped for `net`. */
function swap<T extends NetworkDb>(db: T, engagementId: string, net: Omit<NetworkDb, "settings" | "log">): T {
  const other = <X extends { engagementId: string }>(xs: X[]) => xs.filter((x) => x.engagementId !== engagementId);
  return {
    ...db, hosts: [...other(db.hosts), ...net.hosts], hops: [...other(db.hops), ...net.hops], tunnels: [...other(db.tunnels), ...net.tunnels],
    subnets: [...other(db.subnets), ...net.subnets],
  };
}

/** `db` with the exam engagement's hosts, hops, tunnels and subnets swapped for the artboard's network. */
export function withExamSimNetwork<T extends NetworkDb>(db: T): T {
  return swap(db, E, { hosts, hops, tunnels, subnets });
}

/**
 * The same exam sim before anything is accepted (`?network=exam-sim-suggested`): the path suggests the AD set's external
 * host DMZ on its own and the internal subnet Internal, each alone in its segment, so each label row has one host
 * column to fit in (RAV-245).
 */
export function withExamSimSuggestedNetwork<T extends NetworkDb>(db: T): T {
  return swap(db, E, { hosts: hosts.map((h) => ({ ...h, segment: null })), hops, tunnels, subnets: [] });
}

/*
 * Northwind as the "Network by segment" artboard draws it (design spec §5.2), served in place of the client
 * engagement's network when the audit opens with `?network=segments`: two public hosts (Public by rule), the DMZ, and
 * the Internal network's two subnets, Servers and Workstations, behind a Ligolo tunnel through web-ext01. Workstations
 * has a name but no segment, so the path suggests it Internal ("only via web-ext01"), as the artboard draws it. The
 * names and addresses are the artboard's own synthetic ones: 203.0.113.x and 198.51.100.x are documentation ranges,
 * 172.20.10.x and 10.0.x private lab-style ones.
 */
const C = AUDIT_IDS.clientEngagement;
const nhost = (id: string, name: string, ip: string, over: Partial<Host> = {}): Host => host(id, name, ip, { engagementId: C, os: "windows", ...over });
const northwindHosts: Host[] = [
  nhost("h-nw-vpn", "vpn01", "203.0.113.2", { os: "linux" }),
  nhost("h-nw-mx", "mx01", "203.0.113.5", { os: "linux" }),
  nhost("h-nw-web", "web-ext01", "172.20.10.10", { boardColumn: "privilege-escalation", access: "user", dualHomed: true, publishedIp: "203.0.113.10" }),
  nhost("h-nw-owa", "owa01", "172.20.10.20", { publishedIp: "203.0.113.11" }),
  nhost("h-nw-files", "files01", "10.0.10.12", { boardColumn: "post-exploitation", access: "root" }),
  nhost("h-nw-dc", "dc01", "10.0.10.5", { boardColumn: "post-exploitation", access: "root" }),
  nhost("h-nw-ws42", "ws-0142", "10.0.20.42"),
  nhost("h-nw-ws57", "ws-0157", "10.0.20.57"),
];
const nhop = (id: string, from: string | null, to: string, via: string, min: number): Hop => ({ ...hop(id, to, via, min), engagementId: C, fromHostId: from });
const northwindHops: Hop[] = [
  nhop("hp-nw-1", null, "h-nw-web", "unauthenticated upload on /careers, shell as svc_web", 150),
  nhop("hp-nw-2", "h-nw-web", "h-nw-files", "SMB as backup_svc (password in web.config)", 100),
  nhop("hp-nw-3", "h-nw-files", "h-nw-dc", "WinRM as Administrator (hash from files01)", 60),
];
const northwindTunnels: Tunnel[] = [
  {
    id: "t-nw-ligolo", engagementId: C, kind: "ligolo", viaHostId: "h-nw-web", subnets: ["10.0.10.0/24", "10.0.20.0/24"], callbackIp: "198.51.100.23",
    status: "up", notes: null, createdAt: ago(120), updatedAt: ago(120),
  },
];
const nsubnet = (cidr: string, segment: Subnet["segment"], name: string | null): Subnet => ({ engagementId: C, cidr, segment, name, nameDismissedAt: null, updatedAt: ago(90) });
const northwindSubnets: Subnet[] = [
  nsubnet("172.20.10.0/24", "dmz", null),
  nsubnet("10.0.10.0/24", "internal", "Servers"),
  nsubnet("10.0.20.0/24", null, "Workstations"),
];

/** `db` with the client engagement's network swapped for Northwind, and the artboard's attacker IP. */
export function withSegmentsNetwork<T extends NetworkDb>(db: T): T {
  const out = swap(db, C, { hosts: northwindHosts, hops: northwindHops, tunnels: northwindTunnels, subnets: northwindSubnets });
  return { ...out, settings: { ...out.settings, attackerIp: "198.51.100.23" } };
}

/*
 * The same Northwind before the NAT suggestion is accepted (`?network=segments-nat`, RAV-316): web-ext01 and owa01 sit
 * on the public addresses they were reached on, with no published address and no DMZ set, and each has its interfaces
 * logged (`ip a` in a shell on web-ext01, `ipconfig` on owa01). The private subnet is suggested DMZ ("published as
 * 203.0.113.10 and 203.0.113.11"), with both hosts drawn in it. Synthetic output only.
 */
const PUBLIC: Record<string, string> = { "h-nw-web": "203.0.113.10", "h-nw-owa": "203.0.113.11" };
const natLog = (id: string, hostId: string, ranOn: string, command: string, output: string, min: number): LogEntry => ({
  id, engagementId: C, kind: "command", title: command, titleEdited: false, ranOn, hostIds: [hostId], observations: null,
  returnedNothing: false, private: false, content: { kind: "command", blocks: [{ command, output }] }, at: ago(min), createdAt: ago(min), updatedAt: ago(min),
});
const natLogs: LogEntry[] = [
  natLog("l-nw-nat-web", "h-nw-web", "web-ext01", "ip a", [
    "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN group default qlen 1000",
    "    inet 127.0.0.1/8 scope host lo",
    "2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc mq state UP group default qlen 1000",
    "    inet 172.20.10.10/24 brd 172.20.10.255 scope global eth0",
    "3: eth1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc mq state UP group default qlen 1000",
    "    inet 10.0.10.2/24 brd 10.0.10.255 scope global eth1",
  ].join("\n"), 140),
  natLog("l-nw-nat-owa", "h-nw-owa", "owa01", "ipconfig", [
    "Windows IP Configuration",
    "",
    "Ethernet adapter Ethernet0:",
    "",
    "   IPv4 Address. . . . . . . . . . . : 172.20.10.20",
    "   Subnet Mask . . . . . . . . . . . : 255.255.255.0",
  ].join("\n"), 130),
];

/** `db` with Northwind before the NAT suggestion is accepted. */
export function withSegmentsNatNetwork<T extends NetworkDb>(db: T): T {
  const out = withSegmentsNetwork(db);
  return {
    ...out,
    hosts: out.hosts.map((h) => (PUBLIC[h.id] ? { ...h, ip: PUBLIC[h.id], publishedIp: null } : h)),
    subnets: out.subnets.filter((x) => !(x.engagementId === C && x.cidr === "172.20.10.0/24")),
    log: [...out.log, ...natLogs],
  };
}

/*
 * The same Northwind before its subnets are named (`?network=segments-ad`, RAV-317): Servers is Internal with no name,
 * Workstations has neither, and an ldapsearch of the domain's sites and subnets is logged from a shell on dc01. Servers
 * is suggested its name alone ("from AD sites"); Workstations is suggested Internal by the path, with its name from AD
 * riding on that suggestion. A tracert from a shell on web-ext01 to ws-0142 joins Workstations' evidence as a hint
 * ("ws-0142: 2 hops from web-ext01 via 10.0.10.1", RAV-359). Synthetic output only: example.test is a reserved name.
 */
const SITES = "CN=Subnets,CN=Sites,CN=Configuration,DC=example,DC=test";
const adLog: LogEntry = natLog("l-nw-ad-sites", "h-nw-dc", "dc01", `ldapsearch -x -H ldap://10.0.10.5 -b "${SITES}" "(objectClass=subnet)" cn description`, [
  "# extended LDIF",
  "#",
  `# base <${SITES}> with scope subtree`,
  "",
  `dn: CN=10.0.10.0/24,${SITES}`,
  "cn: 10.0.10.0/24",
  "description: Servers",
  "",
  `dn: CN=10.0.20.0/24,${SITES}`,
  "cn: 10.0.20.0/24",
  "description: Workstations",
  "",
  `dn: CN=10.0.30.0/24,${SITES}`,
  "cn: 10.0.30.0/24",
  "description: Printers",
  "",
  "# numEntries: 3",
].join("\n"), 50);

const traceLog: LogEntry = natLog("l-nw-tracert", "h-nw-ws42", "web-ext01", "tracert 10.0.20.42", [
  "",
  "Tracing route to ws-0142.example.test [10.0.20.42]",
  "over a maximum of 30 hops:",
  "",
  "  1    <1 ms    <1 ms    <1 ms  10.0.10.1",
  "  2     1 ms    <1 ms    <1 ms  ws-0142.example.test [10.0.20.42]",
  "",
  "Trace complete.",
].join("\n"), 45);

/** `db` with Northwind before its subnets are named from AD sites and subnets. */
export function withSegmentsAdNetwork<T extends NetworkDb>(db: T): T {
  const out = withSegmentsNetwork(db);
  const unnamed = (x: Subnet): Subnet | null =>
    x.engagementId !== C ? x : x.cidr === "10.0.10.0/24" ? { ...x, name: null } : x.cidr === "10.0.20.0/24" ? null : x;
  return { ...out, subnets: out.subnets.flatMap((x) => unnamed(x) ?? []), log: [...out.log, adLog, traceLog] };
}
