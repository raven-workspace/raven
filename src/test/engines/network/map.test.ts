import { describe, expect, it } from "vitest";
import { KALI_W, LINE_Y, NODE_H, NODE_W, layoutMap, pathBack, zoneOf, type NodeSize } from "../../../engines/network/map";
import { buildPath } from "../../../engines/network/path";
import { suggestSegments } from "../../../engines/network/suggest";
import type { Host } from "../../../types/host";
import type { Hop, Segment, Subnet, Tunnel } from "../../../types/network";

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
function map(hosts: Host[], hops: Hop[], tunnels: Tunnel[] = [], sizes: Record<string, NodeSize> = {}, subnets: Subnet[] = []) {
  return layoutMap({ hosts, tunnels, path: buildPath(hosts, hops), subnets, size: (id) => sizes[id], kaliHeight: KALI_H });
}
const subnet = (cidr: string, segment: Segment | null, name: string | null = null): Subnet => ({ engagementId: "e1", cidr, segment, name, nameDismissedAt: null, updatedAt: 0 });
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

  it("the No IP zone takes its place in the first-reached order: a hop to one of its hosts moves it up", () => {
    const m = map([WEB, DB, host("x", null)], [hop("p1", null, "x", 1), hop("p2", null, "web02", 2)]);
    expect(m.zones.map((z) => z.id)).toEqual(["none", "10.10.11.0/24"]);
  });

  it("a no-IP host given a segment sits in that segment's box, and the No IP zone goes once it is empty", () => {
    const m = map([WEB, host("x", null, { segment: "dmz" })], []);
    expect(m.zones.map((z) => z.id)).toEqual(["none|dmz", "10.10.11.0/24"]);
    expect(zone(m, "none|dmz")).toMatchObject({ segment: "dmz", hostIds: ["x"] });
    expect(m.zones.some((z) => z.id === "none")).toBe(false);
  });

  it("there is no No IP zone when every host has an IP", () => {
    const m = map([WEB, DB], []);
    expect(m.zones.map((z) => z.id)).toEqual(["10.10.11.0/24"]);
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

describe("layoutMap with segments (design spec §5.2, the \"Network by segment\" artboard)", () => {
  /** Northwind on the artboard: two public hosts, the DMZ behind them, and two internal subnets behind a Ligolo tunnel. */
  const VPN = host("vpn01", "203.0.113.2");
  const MX = host("mx01", "203.0.113.5");
  const WEXT = host("web-ext01", "172.20.10.10");
  const OWA = host("owa01", "172.20.10.20");
  const FILES = host("files01", "10.0.10.12");
  const DC1 = host("dc01", "10.0.10.5");
  const WS1 = host("ws-0142", "10.0.20.42");
  const WS2 = host("ws-0157", "10.0.20.57");
  const NW = [VPN, MX, WEXT, OWA, FILES, DC1, WS1, WS2];
  const NW_HOPS = [hop("n1", null, "web-ext01", 1), hop("n2", "web-ext01", "files01", 2), hop("n3", "files01", "dc01", 3)];
  const NW_TUNNEL = tunnel("t9", "web-ext01", ["10.0.10.0/24", "10.0.20.0/24"]);
  const NW_SUBNETS = [subnet("172.20.10.0/24", "dmz"), subnet("10.0.10.0/24", "internal", "Servers"), subnet("10.0.20.0/24", "internal", "Workstations")];
  const nw = (sizes: Record<string, NodeSize> = {}) => map(NW, NW_HOPS, [NW_TUNNEL], sizes, NW_SUBNETS);

  it("a public subnet is Public with nothing set; a private one has no segment until one is set", () => {
    const m = map([VPN, WEB], []);
    expect(zone(m, "203.0.113.0/24").segment).toBe("public");
    expect(zone(m, "10.10.11.0/24").segment).toBeNull();
  });

  it("a segment set on a public subnet wins over Public", () => {
    const m = map([VPN], [], [], {}, [subnet("203.0.113.0/24", "dmz")]);
    expect(zone(m, "203.0.113.0/24").segment).toBe("dmz");
  });

  it("boxes run left to right in trust order, 64 apart, and subnets with no segment after them", () => {
    const m = map([host("i", "10.0.10.5"), host("d", "172.20.10.10"), host("p", "203.0.113.2"), host("n", "10.9.9.9")], [], [], {}, [
      subnet("10.0.10.0/24", "internal"), subnet("172.20.10.0/24", "dmz"),
    ]);
    const [p, d, i, n] = ["203.0.113.0/24", "172.20.10.0/24", "10.0.10.0/24", "10.9.9.0/24"].map((c) => zone(m, c));
    expect(d.x).toBe(p.x + p.w + 64);
    expect(i.x).toBe(d.x + d.w + 64);
    expect(n.x).toBe(i.x + i.w + 64);
    expect([p, d, i].map((z) => z.nested)).toEqual([false, false, false]);
    expect(m.segments).toEqual([]);
  });

  it("Kali sits in the Public network, in its first cell; its first hops in the next column", () => {
    const m = map([VPN, MX, host("x", "203.0.113.9")], [hop("k", null, "x", 1)]);
    const p = zone(m, "203.0.113.0/24");
    expect(m.kali).toEqual({ x: p.x + 24, y: p.y + 48 });
    expect(at(m, "x")).toMatchObject({ x: p.x + 24 + NODE_W + 56, y: p.y + 48 });
    // vpn01 and mx01 have no hop yet: the next free cells, reading order, under a row as tall as x's node.
    expect(at(m, "vpn01")).toMatchObject({ x: p.x + 24, y: p.y + 48 + NODE_H + 24 });
    expect(at(m, "mx01").y).toBe(at(m, "vpn01").y);
    expect(at(m, "mx01").x).toBe(at(m, "x").x);
  });

  it("with no Public network, Kali stays left of every box", () => {
    const m = map([WEXT], [], [], {}, [subnet("172.20.10.0/24", "dmz")]);
    expect(m.kali.x).toBe(0);
    expect(zone(m, "172.20.10.0/24").x).toBe(KALI_W + 40);
  });

  it("nests a segment's subnets 24 in, 48 down and 24 apart, all as wide as the widest", () => {
    const m = nw({ "web-ext01": { height: 120, chipY: { t9: 100 } } });
    expect(m.segments).toHaveLength(1);
    const box = m.segments[0];
    const [srv, ws] = [zone(m, "10.0.10.0/24"), zone(m, "10.0.20.0/24")];
    expect(box).toMatchObject({ segment: "internal", subnets: 2 });
    expect([srv.nested, srv.name, ws.name]).toEqual([true, "Servers", "Workstations"]);
    expect(srv).toMatchObject({ x: box.x + 24, y: box.y + 48 });
    expect(ws).toMatchObject({ x: srv.x, y: srv.y + srv.h + 24 });
    // files01 → dc01 makes Servers two columns wide; Workstations matches, its two hosts side by side.
    expect(srv.w).toBe(48 + 2 * NODE_W + 56);
    expect(ws.w).toBe(srv.w);
    expect(at(m, "ws-0157").y).toBe(at(m, "ws-0142").y);
    expect(box.w).toBe(srv.w + 48);
    expect(box.h).toBe(48 + srv.h + 24 + ws.h + 24);
  });

  it("the artboard's Northwind: Public, DMZ and Internal side by side, as tall as the tallest", () => {
    const m = nw({ "web-ext01": { height: 120, chipY: { t9: 100 } } });
    const [pub, dmz] = [zone(m, "203.0.113.0/24"), zone(m, "172.20.10.0/24")];
    const internal = m.segments[0];
    expect([pub.y, dmz.y, internal.y]).toEqual([0, 0, 0]);
    expect(pub.h).toBe(internal.h);
    expect(dmz.h).toBe(internal.h);
    expect(dmz.x).toBe(pub.x + pub.w + 64);
    expect(internal.x).toBe(dmz.x + dmz.w + 64);
    // The tunnel runs into each nested subnet, its spine in the gap before the Internal network.
    const edge = m.edges.find((e) => e.id === "tunnel:t9:10.0.20.0/24")!;
    const ws = zone(m, "10.0.20.0/24");
    expect(edge.d).toContain(`${internal.x - 32},`);
    expect(edge.d.endsWith(`H${ws.x}`)).toBe(true);
  });

  it("a host set to a segment leaves its subnet's box for the segment's, which shows the same CIDR, stacked under it", () => {
    const sql = { ...SQL, segment: "dmz" as const };
    const sizes = { sql: { height: 120, chipY: { t1: 94 } } };
    const m = map([WEB, FORGE, DB, sql, DC, APP], EXAM_HOPS, [LIGOLO], sizes, [subnet("172.16.20.0/24", "internal")]);
    const home = zone(m, "10.10.11.0/24");
    const dmz = zone(m, "10.10.11.0/24|dmz");
    expect([...home.hostIds].sort()).toEqual(["db01", "forge", "web02"]);
    expect(dmz).toMatchObject({ cidr: "10.10.11.0/24", segment: "dmz", part: true, hostIds: ["sql"], x: home.x, y: home.y + home.h + 32 });
    expect(at(m, "sql").zoneId).toBe("10.10.11.0/24|dmz");
    // The Internal network is next, centred on the tunnel line, as the "Network" artboard draws it.
    const internal = zone(m, "172.16.20.0/24");
    expect(internal.x).toBe(home.x + home.w + 64);
    expect(internal.y + internal.h / 2).toBe(at(m, "sql").y + 94);
    // Kali, with no Public network, is centred on its first hops, the DMZ host's included.
    const ys = ["web02", "forge", "sql"].map((id) => at(m, id).y + LINE_Y);
    expect(m.kali.y + LINE_Y).toBe((Math.min(...ys) + Math.max(...ys)) / 2);
  });

  it("a segment box reached through a tunnel never rises above the top of the map", () => {
    const m = nw({ "web-ext01": { height: 120, chipY: { t9: 20 } } });
    expect(m.segments[0].y).toBe(0);
  });

  it("every host gone from a subnet takes its box with it; a host set to its subnet's own segment stays", () => {
    const m = map([{ ...WEB, segment: "dmz" }], [], [], {}, []);
    expect(m.zones.map((z) => z.id)).toEqual(["10.10.11.0/24|dmz"]);
    const same = map([{ ...VPN, segment: "public" }], []);
    expect(same.zones.map((z) => z.id)).toEqual(["203.0.113.0/24"]);
  });

  it("a wider range's segment (a labelled scope range) covers the subnets inside it, unless one has its own", () => {
    const m = map([host("a", "10.0.10.5"), host("b", "10.0.20.5")], [], [], {}, [subnet("10.0.0.0/16", "internal"), subnet("10.0.20.0/24", "dmz")]);
    expect(zone(m, "10.0.10.0/24").segment).toBe("internal");
    expect(zone(m, "10.0.20.0/24").segment).toBe("dmz");
  });

  it("names a subnet as set, with or without a segment", () => {
    const m = map([WEB], [], [], {}, [subnet("10.10.11.0/24", null, "Exam")]);
    expect(zone(m, "10.10.11.0/24")).toMatchObject({ name: "Exam", segment: null, nested: false });
  });
});

describe("layoutMap with segment suggestions (design spec §5.2, Segment suggestions)", () => {
  const WEXT = host("web-ext01", "172.20.10.10", { dualHomed: true });
  const FILES = host("files01", "10.0.10.12");
  const DC1 = host("dc01", "10.0.10.5");
  const WS1 = host("ws-0142", "10.0.20.42");
  const WS2 = host("ws-0157", "10.0.20.57");
  const NW = [WEXT, FILES, DC1, WS1, WS2];
  const NW_HOPS = [hop("n1", null, "web-ext01", 1), hop("n2", "web-ext01", "files01", 2), hop("n3", "files01", "dc01", 3)];
  const NW_TUNNEL = tunnel("t9", "web-ext01", ["10.0.10.0/24", "10.0.20.0/24"]);
  const withSuggestions = (hosts: Host[], hops: Hop[], tunnels: Tunnel[], subnets: Subnet[]) => {
    const suggestions = suggestSegments({ hosts, hops, tunnels, subnets });
    return layoutMap({ hosts, tunnels, path: buildPath(hosts, hops), subnets, suggestions, size: () => undefined, kaliHeight: KALI_H });
  };
  const SET = [subnet("172.20.10.0/24", "dmz"), subnet("10.0.10.0/24", "internal", "Servers")];

  it("a suggested subnet sits where Accept would put it, and its segment counts it apart: 1 subnet · 1 suggested", () => {
    const suggested = withSuggestions(NW, NW_HOPS, [NW_TUNNEL], [...SET, subnet("10.0.20.0/24", null, "Workstations")]);
    const accepted = map(NW, NW_HOPS, [NW_TUNNEL], {}, [...SET, subnet("10.0.20.0/24", "internal", "Workstations")]);
    const ws = zone(suggested, "10.0.20.0/24");
    expect(ws).toMatchObject({ segment: "internal", nested: true, name: "Workstations", suggestions: [{ segment: "internal", reason: "only via web-ext01" }] });
    expect(zone(accepted, "10.0.20.0/24").suggestions).toEqual([]);
    expect(zone(suggested, "10.0.10.0/24").suggestions).toEqual([]);
    // No jump on Accept.
    expect([ws.x, ws.y, ws.w, ws.h]).toEqual((({ x, y, w, h }) => [x, y, w, h])(zone(accepted, "10.0.20.0/24")));
    expect(suggested.segments).toEqual([expect.objectContaining({ segment: "internal", subnets: 1, suggested: 1 })]);
    expect(accepted.segments).toEqual([expect.objectContaining({ segment: "internal", subnets: 2, suggested: 0 })]);
  });

  const geometry = (m: ReturnType<typeof map>) => m.zones.map(({ id, x, y, w, h }) => [id, x, y, w, h]);

  it("a suggestion alone in its segment takes a line under the label: its box is 48 taller until Accept, nothing else moves", () => {
    const hosts = [WEXT, host("ws-0142", "10.0.20.42")];
    const hops = [hop("n1", null, "web-ext01", 1)];
    const t = tunnel("t9", "web-ext01", ["10.0.20.0/24"]);
    const dmz = [subnet("172.20.10.0/24", "dmz")];
    const suggested = withSuggestions(hosts, hops, [t], dmz);
    const accepted = map(hosts, hops, [t], {}, [...dmz, subnet("10.0.20.0/24", "internal")]);
    const ws = zone(suggested, "10.0.20.0/24");
    const after = zone(accepted, "10.0.20.0/24");
    expect(ws).toMatchObject({ nested: false, segment: "internal", w: 48 + NODE_W });
    expect(ws.suggestions).toHaveLength(1);
    // Still centred on its tunnel's line, its hosts 48 lower inside it.
    expect([ws.x, ws.w, ws.h, ws.y + ws.h / 2]).toEqual([after.x, after.w, after.h + 48, after.y + after.h / 2]);
    expect(at(suggested, "ws-0142").x).toBe(at(accepted, "ws-0142").x);
    expect(at(suggested, "ws-0142").y - ws.y).toBe(at(accepted, "ws-0142").y - after.y + 48);
    const others = (m: ReturnType<typeof map>) => geometry(m).filter(([id]) => id !== "10.0.20.0/24");
    expect(others(suggested)).toEqual(others(accepted));
  });

  it("a host suggested DMZ alone in its part starts 48 lower, under the suggestion's line", () => {
    const m = withSuggestions(NW, NW_HOPS, [NW_TUNNEL], [subnet("10.0.10.0/24", "internal"), subnet("10.0.20.0/24", "internal")]);
    const accepted = map([{ ...WEXT, segment: "dmz" }, ...NW.slice(1)], NW_HOPS, [NW_TUNNEL], {}, [subnet("10.0.10.0/24", "internal"), subnet("10.0.20.0/24", "internal")]);
    expect(zone(m, "172.20.10.0/24|dmz").nested).toBe(false);
    expect(at(m, "web-ext01").y).toBe(at(accepted, "web-ext01").y + 48);
  });

  it("nested in its segment's box, a suggestion shares the label's row: Accept moves and resizes nothing", () => {
    const suggested = withSuggestions(NW, NW_HOPS, [NW_TUNNEL], [...SET, subnet("10.0.20.0/24", null, "Workstations")]);
    const accepted = map(NW, NW_HOPS, [NW_TUNNEL], {}, [...SET, subnet("10.0.20.0/24", "internal", "Workstations")]);
    expect(geometry(suggested)).toEqual(geometry(accepted));
    expect(at(suggested, "ws-0142").y).toBe(at(accepted, "ws-0142").y);
  });

  it("a host suggested DMZ leaves its subnet for the DMZ part Accept puts it in, its subnet stacked above it", () => {
    const m = withSuggestions(NW, NW_HOPS, [NW_TUNNEL], [subnet("10.0.10.0/24", "internal"), subnet("10.0.20.0/24", "internal")]);
    const part = zone(m, "172.20.10.0/24|dmz");
    expect(part).toMatchObject({ cidr: "172.20.10.0/24", part: true, segment: "dmz", hostIds: ["web-ext01"], suggestions: [{ hostId: "web-ext01" }] });
    expect(at(m, "web-ext01").zoneId).toBe(part.id);
    const accepted = map([{ ...WEXT, segment: "dmz" }, ...NW.slice(1)], NW_HOPS, [NW_TUNNEL], {}, [subnet("10.0.10.0/24", "internal"), subnet("10.0.20.0/24", "internal")]);
    expect(geometry(m)).toEqual(geometry(accepted));
  });

  it("a suggested host joins hosts already set to its segment, so Accept merges nothing", () => {
    const owa = host("owa01", "172.20.10.20", { segment: "dmz" });
    const hosts = [WEXT, owa, ...NW.slice(1)];
    const subnets = [subnet("10.0.10.0/24", "internal"), subnet("10.0.20.0/24", "internal")];
    const m = withSuggestions(hosts, NW_HOPS, [NW_TUNNEL], subnets);
    const part = zone(m, "172.20.10.0/24|dmz");
    expect([...part.hostIds].sort()).toEqual(["owa01", "web-ext01"]);
    expect(part.suggestions.map((x) => x.hostId)).toEqual(["web-ext01"]);
    const accepted = map([{ ...WEXT, segment: "dmz" }, ...hosts.slice(1)], NW_HOPS, [NW_TUNNEL], {}, subnets);
    expect(geometry(m)).toEqual(geometry(accepted));
  });

  it("NAT: a public host sits in the private subnet Accept moves it to, suggested DMZ, and Accept moves nothing", () => {
    const pub = host("web-ext01", "203.0.113.10");
    const output = "2: eth0: <BROADCAST,UP> mtu 1500\n    inet 172.20.10.10/24 scope global eth0";
    const entries = [{
      id: "l1", engagementId: "e1", kind: "command" as const, title: "ip a", titleEdited: false, ranOn: "web-ext01", hostIds: ["web-ext01"],
      observations: null, returnedNothing: false, private: false, content: { kind: "command" as const, blocks: [{ command: "ip a", output }] },
      at: 1, createdAt: 1, updatedAt: 1,
    }];
    const hops = [hop("n1", null, "web-ext01", 1)];
    const suggestions = suggestSegments({ hosts: [pub], hops, tunnels: [], subnets: [], entries });
    const m = layoutMap({ hosts: [pub], tunnels: [], path: buildPath([pub], hops), suggestions, size: () => undefined, kaliHeight: KALI_H });
    expect(m.zones.map((z) => z.id)).toEqual(["172.20.10.0/24"]);
    expect(zone(m, "172.20.10.0/24")).toMatchObject({ segment: "dmz", hostIds: ["web-ext01"], suggestions: [{ source: "nat" }] });
    const moved = { ...pub, ip: "172.20.10.10", publishedIp: "203.0.113.10" };
    const accepted = map([moved], hops, [], {}, [subnet("172.20.10.0/24", "dmz")]);
    expect(at(m, "web-ext01").x).toBe(at(accepted, "web-ext01").x);
    expect(at(m, "web-ext01").y).toBe(at(accepted, "web-ext01").y + 48);
  });

  it("a set segment always wins over a suggestion", () => {
    const suggestions = suggestSegments({ hosts: NW, hops: NW_HOPS, tunnels: [NW_TUNNEL], subnets: [] });
    const subnets = [subnet("10.0.20.0/24", "dmz")];
    const m = layoutMap({ hosts: NW, tunnels: [NW_TUNNEL], path: buildPath(NW, NW_HOPS), subnets, suggestions, size: () => undefined, kaliHeight: KALI_H });
    expect(zone(m, "10.0.20.0/24")).toMatchObject({ segment: "dmz", suggestions: [] });
  });
});
