import { describe, expect, it } from "vitest";
import { suggestSegments, type SuggestInput } from "../../../engines/network/suggest";
import type { Host } from "../../../types/host";
import type { LogEntry } from "../../../types/log";
import type { Service } from "../../../types/service";
import type { Hop, Segment, Subnet, SubnetSegment, Tunnel } from "../../../types/network";

/*
 * Segment suggestions from the path (design spec §5.2, source 2). Synthetic hosts only: documentation ranges for public
 * addresses, lab-style private ones.
 */

const host = (id: string, ip: string | null, p: Partial<Host> = {}): Host => ({
  id, engagementId: "e1", name: id, ip, os: "linux", boardColumn: "information-gathering", boardManual: false,
  access: "none", createdAt: 0, updatedAt: 0, dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, ...p,
});
const hop = (id: string, from: string | null, to: string, at: number): Hop => ({
  id, engagementId: "e1", fromHostId: from, toHostId: to, via: "ssh", logEntryId: null, at, updatedAt: at,
});
const tunnel = (id: string, via: string, subnets: string[], over: Partial<Tunnel> = {}): Tunnel => ({
  id, engagementId: "e1", kind: "ligolo", viaHostId: via, subnets, callbackIp: "", status: "up", notes: null, createdAt: 1, updatedAt: 1, ...over,
});
const subnet = (cidr: string, segment: SubnetSegment | null, name: string | null = null): Subnet => ({ engagementId: "e1", cidr, segment, name, nameDismissedAt: null, updatedAt: 0 });
const suggest = (p: Partial<SuggestInput>) => suggestSegments({ hosts: [], hops: [], tunnels: [], subnets: [], ...p });
const brief = (p: Partial<SuggestInput>) => suggest(p).map((s) => [s.hostId ?? s.cidr, s.segment]);

/** Northwind, as the "Network by segment" artboard draws it: web-ext01 in the DMZ leads into Servers and Workstations. */
const WEB = host("web-ext01", "172.20.10.10", { dualHomed: true });
const OWA = host("owa01", "172.20.10.20");
const FILES = host("files01", "10.0.10.12");
const DC = host("dc01", "10.0.10.5");
const WS = host("ws-0142", "10.0.20.42");
const NORTHWIND = [WEB, OWA, FILES, DC, WS];
const NW_HOPS = [hop("p1", null, "web-ext01", 1), hop("p2", "web-ext01", "files01", 2), hop("p3", "files01", "dc01", 3)];
const LIGOLO = tunnel("t1", "web-ext01", ["10.0.10.0/24", "10.0.20.0/24"]);

describe("suggestSegments: the path (design spec §5.2, Segment suggestions)", () => {
  it("a subnet that answers only through a pivot is suggested Internal, its pivot DMZ on its own", () => {
    const out = suggest({ hosts: NORTHWIND, hops: NW_HOPS, tunnels: [LIGOLO] });
    expect(out).toEqual([
      {
        cidr: "10.0.10.0/24", hostId: null, segment: "internal", source: "path", reason: "only via web-ext01",
        evidence: ["no host here answers from Kali", "Ligolo tunnel through web-ext01", "hop into files01 from web-ext01"],
      },
      {
        cidr: "10.0.20.0/24", hostId: null, segment: "internal", source: "path", reason: "only via web-ext01",
        evidence: ["no host here answers from Kali", "Ligolo tunnel through web-ext01"],
      },
      {
        cidr: "172.20.10.0/24", hostId: "web-ext01", segment: "dmz", source: "path", reason: "only way into 2 subnets",
        evidence: ["answers from Kali", "dual-homed into 10.0.10.0/24 and 10.0.20.0/24", "the only way into 10.0.10.0/24 and 10.0.20.0/24"],
      },
    ]);
  });

  it("the artboard's state: Servers and the DMZ set, so only Workstations is suggested", () => {
    const subnets = [subnet("172.20.10.0/24", "dmz"), subnet("10.0.10.0/24", "internal", "Servers"), subnet("10.0.20.0/24", null, "Workstations")];
    expect(brief({ hosts: NORTHWIND, hops: NW_HOPS, tunnels: [LIGOLO], subnets })).toEqual([["10.0.20.0/24", "internal"]]);
  });

  it("a hop through a pivot is enough, with no tunnel", () => {
    expect(brief({ hosts: [WEB, FILES], hops: [hop("p1", null, "web-ext01", 1), hop("p2", "web-ext01", "files01", 2)] })).toEqual([
      ["10.0.10.0/24", "internal"],
      ["web-ext01", "dmz"],
    ]);
  });

  it("hosts that answer from Kali with nothing behind them get no suggestion", () => {
    const hosts = [host("web02", "10.10.11.51"), host("forge", "10.10.11.42"), host("db01", "10.10.11.60")];
    expect(suggest({ hosts, hops: [hop("p1", null, "web02", 1), hop("p2", null, "forge", 2)] })).toEqual([]);
  });

  it("a subnet with any host that answers from Kali is not behind a pivot", () => {
    const hops = [...NW_HOPS, hop("p4", null, "ws-0142", 4)];
    expect(brief({ hosts: NORTHWIND, hops, tunnels: [LIGOLO] }).map(([k]) => k)).toEqual(["10.0.10.0/24", "web-ext01"]);
  });

  it("hosts found but never reached, with no tunnel to them, say nothing about the path", () => {
    expect(suggest({ hosts: [host("ws-0157", "10.0.20.57")] })).toEqual([]);
  });

  it("the exam sim: the internal subnet listed up front is Internal, the AD set's external host DMZ on its own", () => {
    const sql = host("sql-reporting-prod-replica-02.exam.local", "10.10.11.75", { dualHomed: true });
    const hosts = [host("web02", "10.10.11.51"), sql, host("dc01", "172.16.20.10"), host("app02", "172.16.20.12")];
    const hops = [hop("p1", null, "web02", 1), hop("p2", null, sql.id, 2)];
    const out = suggest({ hosts, hops, tunnels: [tunnel("t1", sql.id, ["172.16.20.0/24"])] });
    expect(out.map((s) => [s.hostId ?? s.cidr, s.segment, s.reason])).toEqual([
      ["172.16.20.0/24", "internal", "only via sql-reporting-prod-replica-02"],
      [sql.id, "dmz", "only way into 172.16.20.0/24"],
    ]);
    expect(out[1].cidr).toBe("10.10.11.0/24");
  });

  it("each pivot is DMZ for the subnet it alone leads into; a subnet with two ways in has neither as its only way", () => {
    const other = host("vpn02", "172.20.10.30", { dualHomed: true });
    const hops = [...NW_HOPS, hop("p4", null, "vpn02", 4), hop("p5", "vpn02", "ws-0142", 5)];
    const out = suggest({ hosts: [...NORTHWIND, other], hops, tunnels: [tunnel("t1", "web-ext01", ["10.0.10.0/24"])] });
    expect(out.map((s) => [s.hostId ?? s.cidr, s.reason])).toEqual([
      ["10.0.10.0/24", "only via web-ext01"],
      ["10.0.20.0/24", "only via vpn02"],
      ["web-ext01", "only way into 10.0.10.0/24"],
      ["vpn02", "only way into 10.0.20.0/24"],
    ]);
    const shared = suggest({ hosts: [...NORTHWIND, other], hops: [...hops, hop("p6", "web-ext01", "ws-0142", 6)] });
    expect(shared.find((s) => s.cidr === "10.0.20.0/24" && !s.hostId)?.reason).toBe("only via vpn02 and web-ext01");
    expect(shared.some((s) => s.hostId === "vpn02")).toBe(false);
  });

  it("a pivot not reached from Kali, or not dual-homed into the subnet, is not suggested DMZ", () => {
    const deeper = [...NW_HOPS, hop("p4", "files01", "ws-0142", 4)];
    expect(brief({ hosts: NORTHWIND, hops: deeper }).map(([k]) => k)).toEqual(["10.0.10.0/24", "10.0.20.0/24", "web-ext01"]);
    const single = { ...WEB, dualHomed: false };
    expect(brief({ hosts: [single, FILES], hops: [hop("p1", null, "web-ext01", 1), hop("p2", "web-ext01", "files01", 2)] })).toEqual([
      ["10.0.10.0/24", "internal"],
    ]);
    // A tunnel through it into the subnet says it is dual-homed into it.
    expect(brief({ hosts: [single, FILES], hops: NW_HOPS.slice(0, 2), tunnels: [tunnel("t1", "web-ext01", ["10.0.10.0/24"])] })).toEqual([
      ["10.0.10.0/24", "internal"],
      ["web-ext01", "dmz"],
    ]);
  });

  it("the DMZ's evidence says dual-homed only when the host is marked so, else names the tunnel", () => {
    const tunnelled = { hosts: [FILES], hops: NW_HOPS.slice(0, 2), tunnels: [tunnel("t1", "web-ext01", ["10.0.10.0/24"])] };
    const evidence = (web: Host) => suggest({ ...tunnelled, hosts: [web, FILES] }).find((x) => x.hostId)!.evidence;
    expect(evidence({ ...WEB, dualHomed: false })).toEqual([
      "answers from Kali", "a tunnel through it into 10.0.10.0/24", "the only way into 10.0.10.0/24",
    ]);
    expect(evidence(WEB)).toEqual(["answers from Kali", "dual-homed into 10.0.10.0/24", "the only way into 10.0.10.0/24"]);
  });

  it("names a host by its short name", () => {
    const fqdn = { ...WEB, name: "web-ext01.northwind.local" };
    expect(suggest({ hosts: [fqdn, FILES], hops: NW_HOPS.slice(0, 2) })[0].reason).toBe("only via web-ext01");
  });

  it("a tunnel's subnet with nothing found in it yet is suggested Internal", () => {
    expect(brief({ hosts: [WEB], hops: NW_HOPS.slice(0, 1), tunnels: [tunnel("t1", "web-ext01", ["10.0.30.0/24"], { kind: "chisel" })] })).toEqual([
      ["10.0.30.0/24", "internal"],
      ["web-ext01", "dmz"],
    ]);
    expect(suggest({ hosts: [WEB], hops: NW_HOPS.slice(0, 1), tunnels: [tunnel("t1", "web-ext01", ["10.0.30.0/24"], { kind: "chisel" })] })[0].evidence)
      .toEqual(["no host here answers from Kali", "Chisel tunnel through web-ext01"]);
  });

  it("a public subnet is Public, never suggested", () => {
    const edge = host("edge01", "203.0.113.2", { dualHomed: true });
    const inside = host("app", "198.51.100.7");
    expect(brief({ hosts: [edge, inside], hops: [hop("p1", null, "edge01", 1), hop("p2", "edge01", "app", 2)] })).toEqual([]);
  });

  it("a host on a public address that is the only way into a private subnet is suggested DMZ on its own", () => {
    const edge = host("edge01", "203.0.113.2", { dualHomed: true });
    expect(brief({ hosts: [edge, FILES], hops: [hop("p1", null, "edge01", 1), hop("p2", "edge01", "files01", 2)] })).toEqual([
      ["10.0.10.0/24", "internal"],
      ["edge01", "dmz"],
    ]);
  });

  it.each<[string, SubnetSegment]>([["Internal", "internal"], ["DMZ", "dmz"], ["dismissed (none)", "none"]])(
    "a subnet set to %s gets no suggestion",
    (_why, segment) => {
      const out = suggest({ hosts: NORTHWIND, hops: NW_HOPS, tunnels: [LIGOLO], subnets: [subnet("10.0.20.0/24", segment)] });
      expect(out.some((s) => s.cidr === "10.0.20.0/24" && !s.hostId)).toBe(false);
    },
  );

  it("a subnet a wider range covers (a labelled scope range) gets no suggestion", () => {
    const out = suggest({ hosts: NORTHWIND, hops: NW_HOPS, tunnels: [LIGOLO], subnets: [subnet("10.0.0.0/16", "internal")] });
    expect(out.map((s) => s.hostId ?? s.cidr)).toEqual(["web-ext01"]);
  });

  it.each<[string, Partial<Host>]>([
    ["set to a segment of its own", { segment: "internal" as Segment }],
    ["whose suggestion was dismissed", { segmentDismissedAt: 5 }],
  ])("a pivot %s gets no suggestion", (_why, over) => {
    const out = suggest({ hosts: [{ ...WEB, ...over }, OWA, FILES, DC, WS], hops: NW_HOPS, tunnels: [LIGOLO] });
    expect(out.some((s) => s.hostId)).toBe(false);
  });

  it("a pivot whose subnet is already the DMZ needs no segment of its own", () => {
    const out = suggest({ hosts: NORTHWIND, hops: NW_HOPS, tunnels: [LIGOLO], subnets: [subnet("172.20.10.0/24", "dmz")] });
    expect(out.some((s) => s.hostId)).toBe(false);
  });

  it("hops and tunnels to hosts that are gone say nothing", () => {
    expect(suggest({ hosts: [FILES], hops: [hop("p1", "gone", "files01", 1)], tunnels: [tunnel("t1", "gone", ["10.0.10.0/24"])] })).toEqual([]);
  });
});

/*
 * NAT (design spec §5.2, source 3; owner, 2026-12-08). Synthetic `ip a` and `ipconfig` output, logged on the host.
 */
const ipA = (...nics: [string, string][]) =>
  nics.map(([name, cidr], i) => `${i + 2}: ${name}: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP\n    inet ${cidr} scope global ${name}`).join("\n");
const IPCONFIG = `Windows IP Configuration

Ethernet adapter Ethernet0:

   IPv4 Address. . . . . . . . . . . : 172.20.10.20(Preferred)
   Subnet Mask . . . . . . . . . . . : 255.255.255.0
Ethernet adapter vEthernet (WSL):

   IPv4 Address. . . . . . . . . . . : 172.28.0.1
   Subnet Mask . . . . . . . . . . . : 255.255.240.0`;
const logged = (hostId: string, output: string, command = "ip a", at = 1): LogEntry => ({
  id: `l-${hostId}-${at}`, engagementId: "e1", kind: "command", title: command, titleEdited: false, ranOn: hostId, hostIds: [hostId],
  observations: null, returnedNothing: false, private: false, content: { kind: "command", blocks: [{ command, output }] },
  at, createdAt: at, updatedAt: at,
});

describe("suggestSegments: NAT (design spec §5.2, Segment suggestions)", () => {
  const PUB_WEB = host("web-ext01", "203.0.113.10");
  const PUB_OWA = host("owa01", "203.0.113.11", { os: "windows" });
  const WEB_IP_A = logged("web-ext01", ipA(["eth0", "172.20.10.10/24"]));

  it("a public host whose logged ip a shows one private interface puts that subnet in the DMZ", () => {
    expect(suggest({ hosts: [PUB_WEB], entries: [WEB_IP_A] })).toEqual([
      {
        cidr: "172.20.10.0/24", hostId: null, segment: "dmz", source: "nat", reason: "published as 203.0.113.10",
        evidence: ["web-ext01 reached on 203.0.113.10", "web-ext01 logged eth0 172.20.10.10/24"],
        readdress: [{ hostId: "web-ext01", ip: "172.20.10.10", publishedIp: "203.0.113.10" }],
      },
    ]);
  });

  it("reads ipconfig, leaving out virtual adapters", () => {
    const out = suggest({ hosts: [PUB_OWA], entries: [logged("owa01", IPCONFIG, "ipconfig")] });
    expect(out.map((s) => [s.cidr, s.readdress])).toEqual([["172.20.10.0/24", [{ hostId: "owa01", ip: "172.20.10.20", publishedIp: "203.0.113.11" }]]]);
  });

  it("two hosts behind one subnet share its suggestion", () => {
    const out = suggest({ hosts: [PUB_WEB, PUB_OWA], entries: [WEB_IP_A, logged("owa01", IPCONFIG, "ipconfig")] });
    expect(out).toHaveLength(1);
    expect(out[0].reason).toBe("published as 203.0.113.10 and 203.0.113.11");
    expect(out[0].readdress!.map((r) => r.hostId)).toEqual(["web-ext01", "owa01"]);
  });

  it("only that: a private host, a public host with no private interface, or with nothing logged, gets nothing", () => {
    expect(suggest({ hosts: [host("web-ext01", "172.20.10.10")], entries: [logged("web-ext01", ipA(["eth0", "172.20.10.10/24"]))] })).toEqual([]);
    expect(suggest({ hosts: [PUB_WEB], entries: [logged("web-ext01", ipA(["eth0", "203.0.113.10/24"]))] })).toEqual([]);
    expect(suggest({ hosts: [PUB_WEB], entries: [logged("web-ext01", ipA(["docker0", "172.17.0.1/16"]))] })).toEqual([]);
    expect(suggest({ hosts: [PUB_WEB] })).toEqual([]);
    // Output logged on Kali says nothing about the host.
    expect(suggest({ hosts: [PUB_WEB], entries: [{ ...WEB_IP_A, ranOn: "kali" }] })).toEqual([]);
  });

  it("of two private interfaces, the one in a subnet the host is a pivot into is left out", () => {
    const two = logged("web-ext01", ipA(["eth0", "172.20.10.10/24"], ["eth1", "10.0.10.1/24"]));
    const byTunnel = suggest({ hosts: [PUB_WEB], tunnels: [tunnel("t1", "web-ext01", ["10.0.10.0/24"])], entries: [two] });
    expect(byTunnel.filter((s) => s.source === "nat").map((s) => s.cidr)).toEqual(["172.20.10.0/24"]);
    const byHop = suggest({
      hosts: [PUB_WEB, FILES], hops: [hop("p1", null, "web-ext01", 1), hop("p2", "web-ext01", "files01", 2)], entries: [two],
    });
    expect(byHop.filter((s) => s.source === "nat").map((s) => s.cidr)).toEqual(["172.20.10.0/24"]);
  });

  it("with two private interfaces and neither behind it, nothing is suggested", () => {
    const two = logged("web-ext01", ipA(["eth0", "172.20.10.10/24"], ["eth1", "10.0.10.1/24"]));
    expect(suggest({ hosts: [PUB_WEB], entries: [two] })).toEqual([]);
  });

  it.each<[string, SubnetSegment]>([["DMZ", "dmz"], ["Internal", "internal"], ["dismissed (none)", "none"]])(
    "a subnet already set to %s (by the scope, by hand or by Dismiss) gets no second suggestion",
    (_why, segment) => {
      expect(suggest({ hosts: [PUB_WEB], entries: [WEB_IP_A], subnets: [subnet("172.20.10.0/24", segment)] })).toEqual([]);
    },
  );

  it("a subnet a labelled scope range covers gets none", () => {
    expect(suggest({ hosts: [PUB_WEB], entries: [WEB_IP_A], subnets: [subnet("172.20.0.0/16", "dmz")] })).toEqual([]);
  });

  it("where the path already suggests the subnet, NAT adds its lines to that suggestion's evidence", () => {
    // owa01's private subnet answers only through web-ext01, so the path suggests it Internal.
    const inside = host("app01", "172.20.10.30");
    const out = suggest({
      hosts: [PUB_WEB, PUB_OWA, inside],
      hops: [hop("p1", null, "web-ext01", 1), hop("p2", "web-ext01", "app01", 2)],
      entries: [logged("owa01", IPCONFIG, "ipconfig")],
    });
    expect(out.map((s) => [s.cidr, s.segment, s.source])).toEqual([["172.20.10.0/24", "internal", "path"]]);
    expect(out[0].evidence.slice(-2)).toEqual(["owa01 reached on 203.0.113.11", "owa01 logged Ethernet0 172.20.10.20/24"]);
  });

  it("a pivot the path suggests DMZ on its own lands in its private subnet instead, as the artboard draws web-ext01", () => {
    const edge = host("web-ext01", "203.0.113.10", { dualHomed: true });
    const out = suggest({
      hosts: [edge, FILES], hops: [hop("p1", null, "web-ext01", 1), hop("p2", "web-ext01", "files01", 2)],
      entries: [logged("web-ext01", ipA(["eth0", "172.20.10.10/24"], ["eth1", "10.0.10.1/24"]))],
    });
    expect(out.map((s) => [s.hostId ?? s.cidr, s.segment, s.source])).toEqual([["10.0.10.0/24", "internal", "path"], ["172.20.10.0/24", "dmz", "nat"]]);
    expect(out[1].evidence).toEqual([
      "web-ext01 reached on 203.0.113.10", "web-ext01 logged eth0 172.20.10.10/24",
      "web-ext01: answers from Kali", "web-ext01: dual-homed into 10.0.10.0/24", "web-ext01: the only way into 10.0.10.0/24",
    ]);
    expect(out[1].replaces).toEqual(["web-ext01"]);
  });

  it("two public hosts logging the same private address (separate NATs) get none: Accept could move only one", () => {
    const azureA = host("vm-a", "203.0.113.20");
    const azureB = host("vm-b", "203.0.113.21");
    const same = (id: string) => logged(id, ipA(["eth0", "10.0.0.4/24"]));
    expect(suggest({ hosts: [azureA, azureB], entries: [same("vm-a"), same("vm-b")] })).toEqual([]);
    // A third host behind the same subnet, on its own address, is still suggested.
    const out = suggest({ hosts: [azureA, azureB, PUB_WEB], entries: [same("vm-a"), same("vm-b"), logged("web-ext01", ipA(["eth0", "10.0.0.5/24"]))] });
    expect(out.map((s) => s.readdress)).toEqual([[{ hostId: "web-ext01", ip: "10.0.0.5", publishedIp: "203.0.113.10" }]]);
  });

  it("a host with a segment of its own, a dismissed suggestion, or whose private address another host has, gets none", () => {
    expect(suggest({ hosts: [{ ...PUB_WEB, segment: "public" }], entries: [WEB_IP_A] })).toEqual([]);
    expect(suggest({ hosts: [{ ...PUB_WEB, segmentDismissedAt: 5 }], entries: [WEB_IP_A] })).toEqual([]);
    expect(suggest({ hosts: [PUB_WEB, host("dup", "172.20.10.10")], entries: [WEB_IP_A] })).toEqual([]);
  });
});

/*
 * AD sites and subnets (design spec §5.2, source 4). Synthetic output in the three shapes the engine reads: ldapsearch
 * LDIF, PowerView's Get-DomainSubnet and Get-ADReplicationSubnet. The domain is example.test.
 */
const SITES = "CN=Subnets,CN=Sites,CN=Configuration,DC=example,DC=test";
const LDIF = [
  "# extended LDIF",
  "# 10.0.10.0/24, Subnets, Sites, Configuration, example.test",
  `dn: CN=10.0.10.0/24,${SITES}`,
  "objectClass: top",
  "objectClass: subnet",
  "cn: 10.0.10.0/24",
  "description: Servers",
  "siteObject: CN=HQ,CN=Sites,CN=Configuration,DC=example,DC=test",
  "",
  `dn: CN=10.0.20.0/24,${SITES}`,
  "objectClass: top",
  "objectClass: subnet",
  "cn: 10.0.20.0/24",
  // "Workstations (internal)", in base64 as ldapsearch writes a value it won't print plainly.
  `description:: ${btoa("Workstations (internal)")}`,
  "",
  `dn: CN=172.20.10.0/24,${SITES}`,
  "objectClass: subnet",
  "cn: 172.20.10.0/24",
  "description: Perimeter DMZ",
  "",
  `dn: CN=10.0.99.0/24,${SITES}`,
  "objectClass: subnet",
  "cn: 10.0.99.0/24",
  "description: Lab internal",
  "",
  "# search result",
  "numEntries: 4",
].join("\n");
const POWERVIEW = [
  "",
  "name                     : 10.0.10.0/24",
  "description              : Servers",
  "siteobject               : CN=HQ,CN=Sites,CN=Configuration,DC=example,DC=test",
  `distinguishedname        : CN=10.0.10.0/24,${SITES}`,
  "objectclass              : {top, subnet}",
  "",
  "name                     : 10.0.20.0/24",
  "description              : Internal workstations",
  `distinguishedname        : CN=10.0.20.0/24,${SITES}`,
  "objectclass              : {top, subnet}",
  "",
].join("\n");
const AD_REPLICATION = [
  "",
  "Description       : Workstations",
  `DistinguishedName : CN=10.0.20.0/24,${SITES}`,
  "Location          :",
  "Name              : 10.0.20.0/24",
  "ObjectClass       : subnet",
  "ObjectGUID        : 00000000-0000-0000-0000-000000000000",
  "Site              : CN=HQ,CN=Sites,CN=Configuration,DC=example,DC=test",
  "",
].join("\n");

describe("suggestSegments: AD sites and subnets (design spec §5.2, Segment suggestions)", () => {
  const ad = (output: string, command: string, at = 1) => logged("dc01", output, command, at);
  // Northwind's subnets with nothing set: the path suggests Workstations and Servers Internal, web-ext01 DMZ.
  const NW = { hosts: NORTHWIND, hops: NW_HOPS, tunnels: [LIGOLO] };
  // Only the DMZ on the map, reached from Kali: no path suggestion to settle it.
  const EDGE = { hosts: [WEB, OWA], hops: [hop("p1", null, "web-ext01", 1)] };
  const named = (p: Partial<SuggestInput>) => suggest(p).map((s) => [s.cidr, s.hostId, s.segment, s.name ?? null, s.source]);

  it("ldapsearch: each subnet on the map suggests its description as its name, and a segment where it says one", () => {
    expect(suggest({ ...EDGE, entries: [ad(LDIF, "ldapsearch -x -b CN=Subnets,CN=Sites,CN=Configuration,DC=example,DC=test")] })).toEqual([
      {
        cidr: "172.20.10.0/24", hostId: null, segment: "dmz", name: "Perimeter DMZ", source: "ad", reason: "from AD sites",
        evidence: ['AD subnet 172.20.10.0/24, description "Perimeter DMZ"'],
      },
    ]);
  });

  it("a description with no segment word suggests a name only", () => {
    const lone = { hosts: [FILES], hops: [hop("p1", null, "files01", 1)] };
    expect(named({ ...lone, entries: [ad(LDIF, "ldapsearch")] })).toEqual([["10.0.10.0/24", null, null, "Servers", "ad"]]);
  });

  it("where the path suggests the subnet, AD's line joins its evidence and its name rides on it", () => {
    const out = suggest({ ...NW, entries: [ad(LDIF, "ldapsearch")] });
    expect(out.map((s) => [s.hostId ?? s.cidr, s.segment, s.name ?? null, s.source])).toEqual([
      ["10.0.10.0/24", "internal", "Servers", "path"],
      ["10.0.20.0/24", "internal", "Workstations (internal)", "path"],
      ["web-ext01", "dmz", null, "path"],
      // The DMZ subnet: the path suggests web-ext01 alone, not its subnet, so AD suggests the subnet.
      ["172.20.10.0/24", "dmz", "Perimeter DMZ", "ad"],
    ]);
    expect(out[1].reason).toBe("only via web-ext01");
    expect(out[1].evidence.at(-1)).toBe('AD subnet 10.0.20.0/24, description "Workstations (internal)"');
  });

  it("PowerView's Get-DomainSubnet: the whole word 'internal', in any case, suggests Internal", () => {
    const set = [subnet("10.0.10.0/24", "internal")];
    const behind = { hosts: [FILES, WS], hops: [hop("p1", null, "files01", 1), hop("p2", null, "ws-0142", 2)], subnets: set };
    expect(named({ ...behind, entries: [ad(POWERVIEW, "Get-DomainSubnet")] })).toEqual([
      ["10.0.10.0/24", null, null, "Servers", "ad"],
      ["10.0.20.0/24", null, "internal", "Internal workstations", "ad"],
    ]);
  });

  it("Get-ADReplicationSubnet with its description", () => {
    const ws = { hosts: [WS], hops: [hop("p1", null, "ws-0142", 1)] };
    expect(named({ ...ws, entries: [ad(AD_REPLICATION, "Get-ADReplicationSubnet -Filter * -Properties Description")] })).toEqual([
      ["10.0.20.0/24", null, null, "Workstations", "ad"],
    ]);
  });

  it("only the whole word counts, and a description with both words suggests DMZ", () => {
    const one = (description: string) => {
      const ldif = `dn: CN=10.0.20.0/24,${SITES}\nobjectClass: subnet\ncn: 10.0.20.0/24\ndescription: ${description}\n`;
      return suggest({ hosts: [WS], hops: [hop("p1", null, "ws-0142", 1)], entries: [ad(ldif, "ldapsearch")] }).map((s) => s.segment);
    };
    expect(one("internalnet")).toEqual([null]);
    expect(one("dmzhosts internalnet")).toEqual([null]);
    expect(one("Lab")).toEqual([null]);
    expect(one("dmz web")).toEqual(["dmz"]);
    expect(one("Internal servers")).toEqual(["internal"]);
    expect(one("INTERNAL")).toEqual(["internal"]);
    expect(one("DMZ internal-facing")).toEqual(["dmz"]);
    expect(one("Internal DMZ")).toEqual(["dmz"]);
    expect(one("DMZ-internal")).toEqual(["dmz"]);
    expect(one("internal dmzhosts")).toEqual(["internal"]);
  });

  it("an AD subnet that isn't on the map suggests nothing", () => {
    expect(suggest({ ...EDGE, entries: [ad(LDIF, "ldapsearch")] }).some((s) => s.cidr === "10.0.99.0/24")).toBe(false);
    expect(suggest({ entries: [ad(LDIF, "ldapsearch")] })).toEqual([]);
  });

  it("a named subnet, or one whose name was dismissed, gets no name; a set, dismissed or public one no segment", () => {
    const e = [ad(LDIF, "ldapsearch")];
    expect(named({ ...EDGE, subnets: [subnet("172.20.10.0/24", null, "Edge")], entries: e })).toEqual([["172.20.10.0/24", null, "dmz", null, "ad"]]);
    const gone = { ...subnet("172.20.10.0/24", null), nameDismissedAt: 5 };
    expect(named({ ...EDGE, subnets: [gone], entries: e })).toEqual([["172.20.10.0/24", null, "dmz", null, "ad"]]);
    expect(named({ ...EDGE, subnets: [subnet("172.20.10.0/24", "none")], entries: e })).toEqual([["172.20.10.0/24", null, null, "Perimeter DMZ", "ad"]]);
    expect(named({ ...EDGE, subnets: [subnet("172.20.0.0/16", "internal")], entries: e })).toEqual([["172.20.10.0/24", null, null, "Perimeter DMZ", "ad"]]);
    expect(named({ ...EDGE, subnets: [subnet("172.20.10.0/24", "dmz", "Edge")], entries: e })).toEqual([]);
    const pub = `dn: CN=203.0.113.0/24,${SITES}\nobjectClass: subnet\ncn: 203.0.113.0/24\ndescription: Edge DMZ\n`;
    expect(named({ hosts: [host("vpn01", "203.0.113.2")], entries: [ad(pub, "ldapsearch")] })).toEqual([["203.0.113.0/24", null, null, "Edge DMZ", "ad"]]);
  });

  it("the newest logged object for a subnet wins; a long description is cut to a name's 40 characters", () => {
    const ws = { hosts: [WS], hops: [hop("p1", null, "ws-0142", 1)] };
    const long = `dn: CN=10.0.20.0/24,${SITES}\nobjectClass: subnet\ncn: 10.0.20.0/24\ndescription: ${"W".repeat(50)}\n`;
    expect(named({ ...ws, entries: [ad(AD_REPLICATION, "Get-ADReplicationSubnet", 1), ad(POWERVIEW, "Get-DomainSubnet", 2)] })).toEqual([
      ["10.0.20.0/24", null, "internal", "Internal workstations", "ad"],
    ]);
    expect(suggest({ ...ws, entries: [ad(long, "ldapsearch")] })[0].name).toBe("W".repeat(40));
  });

  it("output that only looks like it (a host's own description, an object outside Subnets) suggests nothing", () => {
    const ws = { hosts: [WS], hops: [hop("p1", null, "ws-0142", 1)] };
    const computer = [
      "dn: CN=WS-0142,CN=Computers,DC=example,DC=test", "objectClass: computer", "cn: WS-0142", "description: internal workstation",
      "", "name        : 10.0.20.0/24", "description : <img src=x onerror=alert(1)>",
    ].join("\n");
    expect(suggest({ ...ws, entries: [ad(computer, "ldapsearch")] })).toEqual([]);
  });
});

describe("suggestSegments: hints (design spec §5.2: hostnames, domain membership and the service mix)", () => {
  const svc = (hostId: string, port: number, state = "open", protocol: "tcp" | "udp" = "tcp"): Service => ({
    id: `${hostId}-${port}-${protocol}`, hostId, port, protocol, state, nmapService: null, nmapVersion: null, confirmedProduct: null,
    confirmedVersion: null, confirmedEntryId: null, verdict: null, createdAt: 0, updatedAt: 0,
  });
  const ports = (hostId: string, ...ps: number[]) => ps.map((p) => svc(hostId, p));
  const path = { hops: NW_HOPS, tunnels: [LIGOLO] };
  const evidence = (p: Partial<SuggestInput>, key: string) => suggest(p).find((s) => (s.hostId ?? s.cidr) === key)!.evidence;
  const PATH_LINES = ["no host here answers from Kali", "Ligolo tunnel through web-ext01", "hop into files01 from web-ext01"];

  it("hosts with every kind of hint, and no path, NAT, AD or scope source, make no suggestion", () => {
    const hosts = [
      host("web-dmz01", "10.0.30.5"), host("int-files", "10.0.30.6"), host("dc01", "10.0.30.10", { adSetEffective: true }),
      host("sql01", "10.0.30.11"), host("mx01", "10.0.30.25"),
    ];
    const services = [...ports("sql01", 1433, 445), ...ports("mx01", 25, 443)];
    expect(suggest({ hosts, services })).toEqual([]);
    expect(suggest({ hosts, services, hops: hosts.map((h, i) => hop(`p${i}`, null, h.id, i)) })).toEqual([]);
  });

  it("a path suggestion for a subnet holding a domain controller lists its Internal hint after the path's lines", () => {
    expect(evidence({ hosts: NORTHWIND, ...path, services: ports("dc01", 88, 389) }, "10.0.10.0/24"))
      .toEqual([...PATH_LINES, "dc01: 88 and 389 open, reads as Internal"]);
    const inSet = NORTHWIND.map((h) => (h.id === "dc01" ? { ...h, adSetEffective: true } : h));
    expect(evidence({ hosts: inSet, ...path, services: ports("dc01", 53, 88, 389) }, "10.0.10.0/24"))
      .toEqual([...PATH_LINES, "dc01: in the AD set, reads as Internal"]);
  });

  it("a 'dmz' hostname, or only 80 and 443 open, adds a DMZ hint even on an Internal suggestion", () => {
    const hosts = [...NORTHWIND, host("app-dmz-02", "10.0.10.30")];
    expect(evidence({ hosts, ...path, services: ports("files01", 80, 443) }, "10.0.10.0/24")).toEqual([
      ...PATH_LINES, "app-dmz-02: hostname reads as DMZ", "files01: only internet-facing ports (80, 443), reads as DMZ",
    ]);
  });

  it("a hostname reads as Internal only for the whole word 'internal' or 'int', and as nothing with both words", () => {
    const hosts = [
      ...NORTHWIND, host("int-sql01.corp.local", "10.0.10.31"), host("files_internal", "10.0.10.32"),
      host("interview01", "10.0.10.33"), host("printer", "10.0.10.34"), host("dmz-int-gw", "10.0.10.35"),
    ];
    expect(evidence({ hosts, ...path }, "10.0.10.0/24")).toEqual([
      ...PATH_LINES, "files_internal: hostname reads as Internal", "int-sql01: hostname int-sql01.corp.local reads as Internal",
    ]);
  });

  it("a mix of ports with no domain port, or a port that isn't open, adds no service hint", () => {
    const services = [...ports("files01", 22, 80), svc("dc01", 445, "filtered"), svc("dc01", 8080)];
    expect(evidence({ hosts: NORTHWIND, ...path, services }, "10.0.10.0/24")).toEqual(PATH_LINES);
  });

  it("any domain port open reads as Internal, whatever else is open; internet-facing ports count over UDP too", () => {
    const services = [...ports("files01", 80, 445), svc("ws-0142", 500, "open", "udp"), svc("ws-0142", 4500, "open", "udp")];
    expect(evidence({ hosts: NORTHWIND, ...path, services }, "10.0.10.0/24")).toEqual([...PATH_LINES, "files01: 445 open, reads as Internal"]);
    expect(evidence({ hosts: NORTHWIND, ...path, services }, "10.0.20.0/24")).toEqual([
      "no host here answers from Kali", "Ligolo tunnel through web-ext01", "ws-0142: only internet-facing ports (500, 4500), reads as DMZ",
    ]);
  });

  it("a host suggestion lists only that host's hints", () => {
    const services = [...ports("web-ext01", 80, 443), ...ports("owa01", 443)];
    expect(evidence({ hosts: NORTHWIND, ...path, services }, "web-ext01")).toEqual([
      "answers from Kali", "dual-homed into 10.0.10.0/24 and 10.0.20.0/24", "the only way into 10.0.10.0/24 and 10.0.20.0/24",
      "web-ext01: only internet-facing ports (80, 443), reads as DMZ",
    ]);
  });

  it("three or more hosts with the same hint are summarised in one line", () => {
    const dcs = ["dc01", "dc02", "dc03"].map((id, i) => host(id, `10.0.10.${5 + i}`, { adSetEffective: true }));
    const hosts = [WEB, FILES, ...dcs, host("web-dmz-a", "10.0.10.40"), host("web-dmz-b", "10.0.10.41")];
    const services = ports("files01", 445, 3389);
    expect(evidence({ hosts, ...path, services }, "10.0.10.0/24")).toEqual([
      ...PATH_LINES, "web-dmz-a: hostname reads as DMZ", "web-dmz-b: hostname reads as DMZ",
      "3 hosts in the AD set, read as Internal", "files01: 445 and 3389 open, reads as Internal",
    ]);
  });

  it("hints never make, remove or change a suggestion: segment, reason, source and order stay as without them", () => {
    const hosts = NORTHWIND.map((h) => ({ ...h, name: `${h.name}-dmz`, adSetEffective: true }));
    const services = hosts.flatMap((h) => ports(h.id, 80, 443));
    const strip = (xs: ReturnType<typeof suggest>) => xs.map((s) => ({ ...s, evidence: [] }));
    expect(strip(suggest({ hosts, ...path, services }))).toEqual(strip(suggest({ hosts, ...path })));
  });

  it("a NAT suggestion lists the hints of the hosts Accept moves into its subnet", () => {
    const vpn = host("vpn-dmz", "198.51.100.7");
    const entries = [logged("vpn-dmz", ipA(["eth0", "172.20.30.4/24"]))];
    const out = suggest({ hosts: [vpn], entries, services: ports("vpn-dmz", 1194, 443) });
    expect(out.map((s) => [s.source, s.evidence.slice(2)])).toEqual([
      ["nat", ["vpn-dmz: hostname reads as DMZ", "vpn-dmz: only internet-facing ports (443, 1194), reads as DMZ"]],
    ]);
  });
});

describe("suggestSegments: traceroute hints (design spec §5.2: traceroute hops; RAV-359)", () => {
  const path = { hops: NW_HOPS, tunnels: [LIGOLO] };
  const evidence = (p: Partial<SuggestInput>, key: string) => suggest(p).find((s) => (s.hostId ?? s.cidr) === key)!.evidence;
  const PATH_LINES = ["no host here answers from Kali", "Ligolo tunnel through web-ext01", "hop into files01 from web-ext01"];
  const trace = (target: string, ...hops: string[]) =>
    [`traceroute to ${target} (${target}), 30 hops max, 60 byte packets`, ...hops.map((ip, i) => ` ${i + 1}  ${ip}  1.0 ms  1.0 ms  1.0 ms`)].join("\n");
  const traced = (ranOn: string, output: string, at = 1): LogEntry => ({
    id: `l-tr-${ranOn}-${at}`, engagementId: "e1", kind: "command", title: "traceroute", titleEdited: false, ranOn, hostIds: [],
    observations: null, returnedNothing: false, private: false, content: { kind: "command", blocks: [{ command: "traceroute", output }] },
    at, createdAt: at, updatedAt: at,
  });
  const FROM_KALI = traced("kali-vm", trace("172.20.10.10", "10.10.14.1", "* * *", "172.20.10.10"));
  const FROM_WEB = traced("web-ext01", trace("10.0.10.5", "10.0.10.1", "10.0.10.5"));

  it("a traceroute from Kali to a host with a suggestion adds its hop count and first hop to the evidence", () => {
    expect(evidence({ hosts: NORTHWIND, ...path, entries: [FROM_KALI] }, "web-ext01")).toEqual([
      "answers from Kali", "dual-homed into 10.0.10.0/24 and 10.0.20.0/24", "the only way into 10.0.10.0/24 and 10.0.20.0/24",
      "web-ext01: 3 hops from Kali via 10.10.14.1",
    ]);
  });

  it("a traceroute from a pivot names the pivot as its source, on its subnet's suggestion", () => {
    expect(evidence({ hosts: NORTHWIND, ...path, entries: [FROM_WEB] }, "10.0.10.0/24")).toEqual([
      ...PATH_LINES, "dc01: 2 hops from web-ext01 via 10.0.10.1",
    ]);
  });

  it("lists one line per source, the latest run from each, Kali first, between domain membership and the service mix", () => {
    const entries = [
      traced("kali", trace("10.0.10.5", "10.10.14.1", "172.20.10.10", "10.0.10.5"), 1),
      traced("kali", trace("10.0.10.5", "10.10.14.1", "* * *", "172.20.10.10", "10.0.10.5"), 4),
      FROM_WEB,
      traced("files01", trace("10.0.10.5", "10.0.10.5"), 2),
    ];
    const hosts = NORTHWIND.map((h) => (h.id === "dc01" ? { ...h, adSetEffective: true } : h));
    const services: Service[] = [{
      id: "files01-445", hostId: "files01", port: 445, protocol: "tcp", state: "open", nmapService: null, nmapVersion: null,
      confirmedProduct: null, confirmedVersion: null, confirmedEntryId: null, verdict: null, createdAt: 0, updatedAt: 0,
    }];
    expect(evidence({ hosts, ...path, entries, services }, "10.0.10.0/24")).toEqual([
      ...PATH_LINES, "dc01: in the AD set, reads as Internal",
      "dc01: 4 hops from Kali via 10.10.14.1", "dc01: 1 hop from files01", "dc01: 2 hops from web-ext01 via 10.0.10.1",
      "files01: 445 open, reads as Internal",
    ]);
  });

  it("traceroutes alone never make a suggestion, and never change one", () => {
    const hosts = [host("a", "10.0.30.5"), host("b", "10.0.30.6")];
    const entries = [traced("kali", trace("10.0.30.5", "10.10.14.1", "10.0.30.5")), traced("a", trace("10.0.30.6", "10.0.30.6"))];
    expect(suggest({ hosts, entries })).toEqual([]);
    const strip = (xs: ReturnType<typeof suggest>) => xs.map((s) => ({ ...s, evidence: [] }));
    expect(strip(suggest({ hosts: NORTHWIND, ...path, entries: [FROM_KALI, FROM_WEB] }))).toEqual(strip(suggest({ hosts: NORTHWIND, ...path })));
  });

  it("truncated, unreadable or unattributed traceroutes add nothing and raise no error", () => {
    const entries = [
      traced("kali", trace("172.20.10.10", "10.10.14.1", "* * *")),
      traced("kali", "traceroute to web-ext01 (172.20.10.10), 30 hops max\n<b>1</b> ??"),
      traced("", trace("172.20.10.10", "10.10.14.1", "172.20.10.10")),
    ];
    expect(suggest({ hosts: NORTHWIND, ...path, entries })).toEqual(suggest({ hosts: NORTHWIND, ...path }));
  });
});
