import { describe, expect, it } from "vitest";
import { KALI_W, LINE_Y, NODE_H, NODE_W, layoutMap, pathBack, zoneOf, type NodeSize } from "../../../engines/network/map";
import { buildPath } from "../../../engines/network/path";
import type { Host } from "../../../types/host";
import type { Hop, Tunnel } from "../../../types/network";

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

const KALI_H = 64;
function map(hosts: Host[], hops: Hop[], tunnels: Tunnel[] = [], sizes: Record<string, NodeSize> = {}) {
  return layoutMap({ hosts, tunnels, path: buildPath(hosts, hops), size: (id) => sizes[id], kaliHeight: KALI_H });
}
const at = (m: ReturnType<typeof map>, id: string) => m.nodes.find((n) => n.host.id === id)!;
const zone = (m: ReturnType<typeof map>, id: string) => m.zones.find((z) => z.id === id)!;

/** The exam sim on the "Network" artboard, without its segments (their own issue). */
const WEB = host("web02", "10.10.11.51");
const FORGE = host("forge", "10.10.11.42");
const DB = host("db01", "10.10.11.60");
const SQL = host("sql", "10.10.11.75", { dualHomed: true });
const DC = host("dc01", "172.16.20.10");
const APP = host("app02", "172.16.20.12");
const EXAM = [WEB, FORGE, DB, SQL, DC, APP];
const EXAM_HOPS = [hop("p1", null, "web02", 1), hop("p2", null, "forge", 2), hop("p3", null, "sql", 3)];
const LIGOLO = tunnel("t1", "sql", ["172.16.20.0/24"]);

describe("zoneOf", () => {
  it("is the IP's /24 when no tunnel subnet holds it", () => {
    expect(zoneOf("10.10.11.51", [])).toBe("10.10.11.0/24");
  });

  it("is none with no IP", () => {
    expect(zoneOf(null, [])).toBe("none");
  });
});

describe("layoutMap", () => {
  it("puts every host in its subnet: the tunnel subnet that holds it, else its /24", () => {
    const m = map(EXAM, EXAM_HOPS, [LIGOLO]);
    expect(m.zones.map((z) => [z.id, [...z.hostIds].sort()])).toEqual([
      ["10.10.11.0/24", ["db01", "forge", "sql", "web02"]],
      ["172.16.20.0/24", ["app02", "dc01"]],
    ]);
    expect(zone(m, "172.16.20.0/24").via).toEqual({ tunnelId: "t1", pivotId: "sql" });
    expect(zone(m, "10.10.11.0/24").via).toBeNull();
  });

  it("the narrowest tunnel subnet wins over a wider one", () => {
    const m = map([host("a", "10.1.2.3"), host("p", "192.168.1.5")], [], [tunnel("t1", "p", ["10.0.0.0/8", "10.1.2.0/24"])]);
    expect(at(m, "a").zoneId).toBe("10.1.2.0/24");
    // The wider subnet is still drawn, with no hosts yet.
    expect(zone(m, "10.0.0.0/8").hostIds).toEqual([]);
  });

  it("lays Kali 40 left of the first zone and nodes 24 in and 48 down", () => {
    const m = map(EXAM, EXAM_HOPS, [LIGOLO]);
    const z = zone(m, "10.10.11.0/24");
    expect(m.kali.x).toBe(0);
    expect(z.x).toBe(KALI_W + 40);
    expect(z.w).toBe(NODE_W + 48);
    expect(at(m, "web02")).toMatchObject({ x: z.x + 24, y: z.y + 48 });
  });

  it("rows go in hop order, 24 below the tallest node; a host with no hop takes the next free cell", () => {
    const m = map(EXAM, EXAM_HOPS, [LIGOLO], { forge: { height: 100, chipY: {} } });
    const y = (id: string) => at(m, id).y;
    expect(y("forge") - y("web02")).toBe(NODE_H + 24);
    expect(y("sql") - y("forge")).toBe(100 + 24);
    // db01 has no hop yet: after the reached hosts.
    expect(y("db01") - y("sql")).toBe(NODE_H + 24);
  });

  it("columns by hop depth inside a zone, 56 apart; the first child shares its parent's row", () => {
    const hosts = [host("a", "10.0.0.1"), host("b", "10.0.0.2"), host("c", "10.0.0.3")];
    const m = map(hosts, [hop("1", null, "a", 1), hop("2", "a", "b", 2), hop("3", "a", "c", 3)]);
    expect(at(m, "b").x - at(m, "a").x).toBe(NODE_W + 56);
    expect(at(m, "b").y).toBe(at(m, "a").y);
    expect(at(m, "c").x).toBe(at(m, "b").x);
    expect(at(m, "c").y).toBe(at(m, "b").y + NODE_H + 24);
    expect(zone(m, "10.0.0.0/24").w).toBe(48 + 2 * NODE_W + 56);
  });

  it("a tunnel's zone sits 64 right of its pivot's zone, centred on the tunnel line", () => {
    const sizes = { sql: { height: 120, chipY: { t1: 94 } } };
    const m = map(EXAM, EXAM_HOPS, [LIGOLO], sizes);
    const home = zone(m, "10.10.11.0/24");
    const away = zone(m, "172.16.20.0/24");
    expect(away.x).toBe(home.x + home.w + 64);
    expect(away.y + away.h / 2).toBe(at(m, "sql").y + 94);
    const edge = m.edges.find((e) => e.kind === "tunnel")!;
    expect(edge).toMatchObject({ id: "tunnel:t1:172.16.20.0/24", status: "up" });
    expect(edge.d).toBe(`M${at(m, "sql").x + NODE_W},${at(m, "sql").y + 94} H${away.x}`);
  });

  it("a tunnel's zones stack 32 apart", () => {
    const m = map([host("p", "10.0.0.1"), host("x", "172.16.1.5")], [hop("1", null, "p", 1)], [tunnel("t", "p", ["172.16.1.0/24", "172.16.2.0/24"])]);
    const [a, b] = [zone(m, "172.16.1.0/24"), zone(m, "172.16.2.0/24")];
    expect(b.x).toBe(a.x);
    expect(b.y).toBe(a.y + a.h + 32);
  });

  it("zones not reached through a tunnel run left to right in the order first reached", () => {
    const hosts = [host("a", "10.0.1.5"), host("b", "10.0.2.5"), host("c", "10.0.3.5")];
    const m = map(hosts, [hop("1", null, "b", 1), hop("2", null, "a", 2)]);
    const xs = ["10.0.2.0/24", "10.0.1.0/24", "10.0.3.0/24"].map((z) => zone(m, z).x);
    expect(xs).toEqual([...xs].sort((p, q) => p - q));
    expect(xs[1] - xs[0]).toBe(NODE_W + 48 + 64);
  });

  it("centres Kali on the lines of its first hops", () => {
    const m = map(EXAM, EXAM_HOPS, [LIGOLO]);
    const ys = ["web02", "forge", "sql"].map((id) => at(m, id).y + LINE_Y);
    expect(m.kali.y + LINE_Y).toBe((Math.min(...ys) + Math.max(...ys)) / 2);
  });

  it("draws hops as elbows out of the parent's right edge, 20 to the spine, rounded 8", () => {
    const m = map(EXAM, EXAM_HOPS, [LIGOLO]);
    const web = at(m, "web02");
    const e = m.edges.find((x) => x.id === "hop:web02")!;
    const ky = m.kali.y + LINE_Y;
    expect(e.kind).toBe("hop");
    expect(e.d).toBe(`M${KALI_W},${ky} H${KALI_W + 12} Q${KALI_W + 20},${ky} ${KALI_W + 20},${ky - 8} V${web.y + LINE_Y + 8} Q${KALI_W + 20},${web.y + LINE_Y} ${KALI_W + 28},${web.y + LINE_Y} H${web.x}`);
  });

  it("an unrecorded way in is its own edge kind", () => {
    const hosts = [host("a", "10.0.0.1"), host("b", "10.0.0.2")];
    const m = map(hosts, [hop("1", "a", "b", 1)]);
    expect(m.edges.find((e) => e.id === "hop:a")!.kind).toBe("unrecorded");
    expect(m.edges.find((e) => e.id === "hop:b")!.kind).toBe("hop");
  });

  it("with no hosts: Kali alone", () => {
    const m = map([], []);
    expect(m).toMatchObject({ zones: [], nodes: [], edges: [], kali: { x: 0, y: 0 }, width: KALI_W, height: KALI_H });
  });

  it("with hosts but no hops: every host in its zone, no edges", () => {
    const m = map([WEB, DB], []);
    expect(m.edges).toEqual([]);
    expect(m.nodes.map((n) => n.parentId)).toEqual([null, null]);
    expect(zone(m, "10.10.11.0/24").hostIds).toEqual(["web02", "db01"]);
  });

  it("hosts with no IP get a zone of their own, last", () => {
    const m = map([WEB, host("x", null)], []);
    expect(m.zones.map((z) => z.id)).toEqual(["10.10.11.0/24", "none"]);
    expect(zone(m, "none").cidr).toBeNull();
  });

  it("lights the way back to Kali: each hop up the chain and the tunnel into a zone on it", () => {
    const m = map(EXAM, [...EXAM_HOPS, hop("p4", "sql", "dc01", 4)], [LIGOLO]);
    expect([...pathBack(m, "dc01")].sort()).toEqual(["hop:dc01", "hop:sql", "tunnel:t1:172.16.20.0/24"]);
    expect([...pathBack(m, "db01")]).toEqual([]);
  });

  it("a host in a tunnel's zone with no hop lights the tunnel, then the pivot's way back", () => {
    const m = map(EXAM, EXAM_HOPS, [LIGOLO]);
    expect([...pathBack(m, "dc01")].sort()).toEqual(["hop:sql", "tunnel:t1:172.16.20.0/24"]);
  });

  it("every tunnel into a subnet draws its edge; the oldest places and names the zone", () => {
    const chisel = tunnel("t0", "forge", ["172.16.20.0/24"], { kind: "chisel", status: "down", createdAt: 0 });
    const m = map(EXAM, EXAM_HOPS, [LIGOLO, chisel]);
    const z = zone(m, "172.16.20.0/24");
    expect(z.via).toEqual({ tunnelId: "t0", pivotId: "forge" });
    expect(z.tunnels.map((t) => t.tunnelId)).toEqual(["t0", "t1"]);
    expect(m.edges.filter((e) => e.kind === "tunnel").map((e) => [e.id, e.status])).toEqual([
      ["tunnel:t0:172.16.20.0/24", "down"],
      ["tunnel:t1:172.16.20.0/24", "up"],
    ]);
    expect([...pathBack(m, "app02")].sort()).toEqual(["hop:forge", "hop:sql", "tunnel:t0:172.16.20.0/24", "tunnel:t1:172.16.20.0/24"]);
  });
});
