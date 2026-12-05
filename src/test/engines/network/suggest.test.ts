import { describe, expect, it } from "vitest";
import { suggestSegments, type SuggestInput } from "../../../engines/network/suggest";
import type { Host } from "../../../types/host";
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
const subnet = (cidr: string, segment: SubnetSegment | null, name: string | null = null): Subnet => ({ engagementId: "e1", cidr, segment, name, updatedAt: 0 });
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
