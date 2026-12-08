import type { Host } from "../../types/host";
import { SEGMENTS, type Segment, type Subnet, type SubnetSegment, type Tunnel } from "../../types/network";
import { ipToInt, networkOf, parseCidr } from "../parse/scope";
import type { NetworkPath, PathNode } from "./path";
import { inheritedSegment, isPublic, storedSegment } from "./segments";
import type { SegmentSuggestion } from "./suggest";

/*
 * The network map's layout (design §5.2): every host in its subnet zone, Kali left of the zones, hops and tunnels as
 * edges. Pure: node heights come in from the renderer, which measures them; everything else is decided here.
 */

/** A host node's width. */
export const NODE_W = 256;
/** The Kali node's width. */
export const KALI_W = 208;
/** Between hop-depth columns inside a zone. */
const COL_GAP = 56;
/** Rows clear the tallest node in them by this much. */
const ROW_GAP = 24;
/** Nodes sit this far inside a zone's sides and bottom… */
const ZONE_PAD = 24;
/** …and this far below its top (under the label). */
const ZONE_TOP = 48;
/** A suggestion alone in its box takes a line under the label: the box is this much taller while it's suggested. */
const SUGGEST_ROW = 48;
/** Between zones left to right. */
const ZONE_GAP_X = 64;
/** Between subnets nested in a segment's box. */
const NEST_GAP = 24;
/** Between zones stacked in one column. */
const ZONE_GAP_Y = 32;
/** Kali sits this far left of the first zone. */
const KALI_GAP = 40;
/** A hop leaves and enters a node at the middle of its first line (8px padding + half its 20px line). */
export const LINE_Y = 18;
/** A parent's spine runs this far right of its right edge. */
const SPINE = 20;
/** Edge corners. */
const RADIUS = 8;
/** A node's height before it has been measured (head, IP, one via line), and an empty zone's one row. */
export const NODE_H = 84;

/** What the renderer measured of a node: its height, and each tunnel chip's middle from the node's top. */
export interface NodeSize {
  height: number;
  chipY: Record<string, number>;
}

export interface MapZone {
  /** The zone's CIDR, or `none` for hosts with no IP. */
  id: string;
  cidr: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  hostIds: string[];
  /** Set when the zone is a tunnel's subnet (it does not hold the pivot itself). */
  via: { tunnelId: string; pivotId: string } | null;
  /** Every tunnel into the zone, the one it is placed by (`via`) first; each draws its own edge. */
  tunnels: { tunnelId: string; pivotId: string }[];
  /** Its segment: the box it is (alone in it) or sits in (`nested`); null with none. */
  segment: Segment | null;
  /** Drawn inside its segment's box, with the segment's other subnets. */
  nested: boolean;
  /** Holds only hosts set to this segment on their own, which left their subnet's box (`cidr` is still theirs). */
  part: boolean;
  /** The subnet's name ("Servers"), as set by hand. */
  name: string | null;
  /** The segment stored on the subnet's own row (`none` clears a wider range's); null with no row or none set. */
  own: SubnetSegment | null;
  /** The segment a wider range gives the subnet (a scope label on a /16), which its own row overrides. */
  inherited: Segment | null;
  /**
   * What is only suggested here (design spec §5.2, Segment suggestions), drawn where Accept would put it: the subnet's
   * own segment, or for a part each of its hosts suggested to it. Empty when nothing is.
   */
  suggestions: SegmentSuggestion[];
}

/** A segment's box holding more than one subnet (one subnet is drawn as the box itself, a `MapZone`). */
export interface MapSegment {
  segment: Segment;
  x: number;
  y: number;
  w: number;
  h: number;
  /** How many subnets it nests that are set to it… */
  subnets: number;
  /** …and how many are only suggested. */
  suggested: number;
}

export interface MapNode {
  host: Host;
  x: number;
  y: number;
  zoneId: string;
  /** Its place in the hop tree; null when no hop reaches it or leaves it (no hop yet). */
  node: PathNode | null;
  /** The node it hangs from: a host id, `kali`, or null when it has no hop yet. */
  parentId: string | null;
}

export type EdgeKind = "hop" | "unrecorded" | "tunnel";

export interface MapEdge {
  /** `hop:<child>` for a hop (one way in per host); `tunnel:<tunnel>:<zone>` for a tunnel into one of its zones. */
  id: string;
  kind: EdgeKind;
  d: string;
  /** Up or down, for a tunnel. */
  status?: Tunnel["status"];
}

export interface NetworkMap {
  kali: { x: number; y: number };
  zones: MapZone[];
  segments: MapSegment[];
  nodes: MapNode[];
  edges: MapEdge[];
  width: number;
  height: number;
}

export interface MapInput {
  hosts: Host[];
  tunnels: Tunnel[];
  path: NetworkPath;
  /** What the user set on subnets (segment, name); a public subnet with none is Public. */
  subnets?: Subnet[];
  /** DMZ and Internal as suggested (`suggestSegments`): drawn where Accept would put them. A suggested name rides along. */
  suggestions?: SegmentSuggestion[];
  /** A host node's measured size; NODE_H and no chips until measured. */
  size: (hostId: string) => NodeSize | undefined;
  kaliHeight: number;
}

/** The zone of hosts with no IP. */
export const NO_IP = "none";
/** Kali's id in a grid and as a parent. */
const KALI = "kali";

export interface TunnelSubnet { cidr: string; base: number; mask: number; prefix: number; tunnel: Tunnel }

/** A tunnel's subnets that parse, as normalised CIDRs, in the tunnels' creation order. */
export function tunnelSubnets(tunnels: Tunnel[]): TunnelSubnet[] {
  const out: TunnelSubnet[] = [];
  const ordered = [...tunnels].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  for (const t of ordered) {
    for (const raw of t.subnets) {
      const c = parseCidr(raw.trim());
      if (!c) continue;
      const prefix = raw.includes("/") ? Number(raw.split("/")[1]) : 32;
      const cidr = networkOf(intToIp(c.base), prefix);
      out.push({ cidr, base: c.base, mask: c.mask, prefix, tunnel: t });
    }
  }
  return out;
}

const intToIp = (n: number) => `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;

/**
 * The zone a host sits in: the tunnel subnet that holds its IP (the narrowest, then the oldest tunnel's), else its
 * IP's /24; `none` with no IP.
 */
export function zoneOf(ip: string | null, subnets: TunnelSubnet[]): string {
  const n = ip ? ipToInt(ip) : null;
  if (n === null) return NO_IP;
  let best: TunnelSubnet | undefined;
  for (const s of subnets) if (((n & s.mask) >>> 0) === s.base && (!best || s.prefix > best.prefix)) best = s;
  return best ? best.cidr : networkOf(ip!, 24);
}

/** Orders CIDRs by address, then prefix; `none` last. */
export function byAddress(a: string, b: string): number {
  if (a === NO_IP || b === NO_IP) return a === b ? 0 : a === NO_IP ? 1 : -1;
  const [ia, pa] = a.split("/");
  const [ib, pb] = b.split("/");
  return ipToInt(ia)! - ipToInt(ib)! || Number(pa) - Number(pb);
}

/** A hop's corner path: out of (x1, y1), along to the spine at `sx`, up or down it, then into (x2, y2). */
function elbow(x1: number, y1: number, sx: number, x2: number, y2: number): string {
  const dy = y2 - y1;
  if (Math.abs(dy) < 0.5) return `M${x1},${y1} H${x2}`;
  const r = Math.min(RADIUS, Math.abs(dy) / 2, Math.abs(sx - x1), Math.abs(x2 - sx));
  const s = Math.sign(dy);
  const out = Math.sign(sx - x1) || 1;
  const into = Math.sign(x2 - sx) || 1;
  return (
    `M${x1},${y1} H${sx - out * r} Q${sx},${y1} ${sx},${y1 + s * r} ` +
    `V${y2 - s * r} Q${sx},${y2} ${sx + into * r},${y2} H${x2}`
  );
}

/** A subnet of the map, or the part of one whose hosts were set to a segment of their own. */
interface Member {
  /** The zone's id: its CIDR (or `none`); a part is `<cidr>|<segment>`. */
  id: string;
  cidr: string;
  hostIds: string[];
  segment: Segment | null;
  /** Holds only hosts that left their subnet for this segment. */
  part: boolean;
  /** What is only suggested here: the subnet's segment, or a part's hosts suggested to it. */
  suggestions: SegmentSuggestion[];
}

/** A top-level box: one segment's subnets, or one subnet with no segment. */
interface Box {
  segment: Segment | null;
  members: Member[];
  /** Kali sits in it: the Public network. */
  kali: boolean;
  /** Its place left to right before columns merge; a tunnel's zone with no segment has none (it follows its pivot). */
  order: number | undefined;
  w: number;
  h: number;
  /** Each member's offset in the box, and Kali's. */
  at: Map<string, { x: number; y: number }>;
}

/**
 * Builds the map: subnets (and the parts of them set to a segment on their own), each subnet's grid, subnets into
 * segment boxes, boxes into columns, then Kali and the edges.
 */
export function layoutMap({ hosts, tunnels, path, subnets = [], suggestions = [], size, kaliHeight }: MapInput): NetworkMap {
  const byId = new Map(hosts.map((h) => [h.id, h]));
  const tsubs = tunnelSubnets(tunnels.filter((t) => byId.has(t.viaHostId)));
  const heightOf = (id: string) => (id === KALI ? kaliHeight : size(id)?.height || NODE_H);

  // Every path node, in hop order (depth first), with its parent.
  const order: { node: PathNode; parentId: string }[] = [];
  const walk = (n: PathNode, parentId: string) => {
    order.push({ node: n, parentId });
    for (const c of n.children) walk(c, n.host.id);
  };
  for (const r of path.roots) walk(r, KALI);
  const pathOf = new Map(order.map((o) => [o.node.host.id, o]));
  const reachedAt = (id: string) => {
    const n = pathOf.get(id)?.node;
    if (!n) return Infinity;
    return n.hop?.at ?? Math.min(Infinity, ...n.children.map((c) => c.hop?.at ?? Infinity));
  };

  // Subnets: every tunnel subnet (even with no hosts yet), then each host's.
  const zoneHosts = new Map<string, string[]>();
  const tunnelsInto = new Map<string, Tunnel[]>();
  for (const s of tsubs) {
    if (!zoneHosts.has(s.cidr)) zoneHosts.set(s.cidr, []);
    const into = tunnelsInto.get(s.cidr) ?? [];
    if (!into.includes(s.tunnel)) tunnelsInto.set(s.cidr, [...into, s.tunnel]);
  }
  // A host a suggestion re-addresses (NAT) sits in the subnet of the address Accept gives it, so Accept moves nothing.
  const movedTo = new Map(suggestions.flatMap((x) => x.readdress ?? []).map((r) => [r.hostId, r.ip]));
  const subnetOfHost = new Map<string, string>();
  for (const h of hosts) {
    const z = zoneOf(movedTo.get(h.id) ?? h.ip, tsubs);
    subnetOfHost.set(h.id, z);
    if (!zoneHosts.has(z)) zoneHosts.set(z, []);
    zoneHosts.get(z)!.push(h.id);
  }
  // A tunnel subnet that holds its own pivot is just where the pivot sits: no tunnel into it. Of the rest, the oldest
  // tunnel places the zone and names it; every one draws its edge.
  const tunnelOf = new Map<string, Tunnel>();
  for (const [z, ts] of tunnelsInto) {
    const into = ts.filter((t) => subnetOfHost.get(t.viaHostId) !== z);
    if (into.length === 0) tunnelsInto.delete(z);
    else {
      tunnelsInto.set(z, into);
      tunnelOf.set(z, into[0]);
    }
  }

  // Segments: a subnet's as set, else Public for a public one, else as suggested; a host set (or suggested) to another
  // segment leaves for that one's box. A suggested host sits in the part Accept would put it in, with any hosts already
  // set to that segment, so Accept moves nothing.
  const stored = new Map(subnets.map((s) => [s.cidr, s]));
  const subnetSuggestion = new Map(suggestions.filter((x) => !x.hostId).map((x) => [x.cidr, x]));
  const hostSuggestion = new Map(suggestions.filter((x) => x.hostId).map((x) => [x.hostId!, x]));
  const setSegmentOf = (cidr: string): Segment | null =>
    cidr === NO_IP ? null : storedSegment(cidr, subnets) ?? (isPublic(cidr) ? "public" : null);
  const members: Member[] = [];
  const memberOfHost = new Map<string, Member>();
  for (const [cidr, ids] of zoneHosts) {
    const set = setSegmentOf(cidr);
    // A subnet with a segment set takes only a suggested name (AD); the segment's suggestion would be stale.
    const offered = subnetSuggestion.get(cidr) ?? null;
    const suggested = offered && (set === null || offered.segment === null) ? offered : null;
    const own = set ?? suggested?.segment ?? null;
    const home: Member = { id: cidr, cidr, hostIds: [], segment: own, part: false, suggestions: suggested ? [suggested] : [] };
    const parts = new Map<string, Member>();
    for (const id of ids) {
      const h = byId.get(id)!;
      const hostSuggested = h.segment ? undefined : hostSuggestion.get(id);
      const seg = h.segment ?? hostSuggested?.segment ?? own;
      let m = home;
      if (seg !== own && seg) {
        const key = `${cidr}|${seg}`;
        m = parts.get(key) ?? { id: key, cidr, hostIds: [], segment: seg, part: true, suggestions: [] };
        parts.set(key, m);
        if (hostSuggested) m.suggestions.push(hostSuggested);
      }
      m.hostIds.push(id);
      memberOfHost.set(id, m);
    }
    // Every host left: the subnet's own box goes, unless a tunnel leads to it.
    if (home.hostIds.length > 0 || parts.size === 0 || tunnelOf.has(cidr)) members.push(home);
    members.push(...parts.values());
  }
  const firstReach = (m: Member) => Math.min(Infinity, ...m.hostIds.map(reachedAt));
  const byReach = (a: Member, b: Member) =>
    firstReach(a) - firstReach(b) || byAddress(a.cidr, b.cidr) || Number(a.part) - Number(b.part);

  // Boxes: one per segment in trust order, its subnets in the order first reached; then each subnet with no segment,
  // in the order first reached, a tunnel's after its pivot.
  const boxes: Box[] = [];
  for (const seg of SEGMENTS) {
    const ms = members.filter((m) => m.segment === seg).sort(byReach);
    if (ms.length > 0) boxes.push({ segment: seg, members: ms, kali: seg === "public", order: boxes.length, w: 0, h: 0, at: new Map() });
  }
  const loose = members.filter((m) => m.segment === null).sort(byReach);
  for (const m of loose.filter((x) => !tunnelOf.has(x.id))) {
    boxes.push({ segment: null, members: [m], kali: false, order: boxes.length, w: 0, h: 0, at: new Map() });
  }
  for (const m of loose.filter((x) => tunnelOf.has(x.id)).sort((a, b) => byAddress(a.cidr, b.cidr))) {
    boxes.push({ segment: null, members: [m], kali: false, order: undefined, w: 0, h: 0, at: new Map() });
  }
  const kaliBox = boxes.find((b) => b.kali);
  const boxOf = new Map<string, Box>();
  for (const b of boxes) for (const m of b.members) boxOf.set(m.id, b);

  // Each member's grid: reached hosts by hop depth inside it (a host's first child shares its row), then hosts with
  // no hop yet in the next free cells, reading order, across at least `minCols` columns. Kali, when it sits in the
  // member, takes the first cell and its first hops the next column.
  interface Local { w: number; h: number; cols: number; at: Map<string, { x: number; y: number }> }
  const gridOf = (m: Member, withKali: boolean, minCols: number, top = ZONE_TOP): Local => {
    const inZone = new Set(m.hostIds);
    const cell = new Map<string, { r: number; c: number }>();
    const taken = new Set<string>();
    let rows = 0;
    let cols = minCols;
    const put = (id: string, r: number, c: number) => {
      cell.set(id, { r, c });
      taken.add(`${r},${c}`);
      rows = Math.max(rows, r + 1);
      cols = Math.max(cols, c + 1);
    };
    const place = (n: PathNode, r: number, c: number): number => {
      put(n.host.id, r, c);
      let next = r;
      for (const k of n.children) if (inZone.has(k.host.id)) next = place(k, next, c + 1);
      return Math.max(r + 1, next);
    };
    let row = 0;
    if (withKali) put(KALI, 0, 0);
    for (const { node, parentId } of order) {
      if (!inZone.has(node.host.id) || (parentId !== KALI && inZone.has(parentId))) continue;
      row = place(node, row, withKali && parentId === KALI ? 1 : 0);
    }
    const ipKey = (id: string) => ipToInt(byId.get(id)!.ip ?? "") ?? Infinity;
    const unreached = m.hostIds
      .filter((id) => !pathOf.has(id))
      .sort((a, b) => ipKey(a) - ipKey(b) || byId.get(a)!.name.localeCompare(byId.get(b)!.name));
    let free = 0;
    for (const id of unreached) {
      while (taken.has(`${Math.floor(free / cols)},${free % cols}`)) free++;
      put(id, Math.floor(free / cols), free % cols);
      free++;
    }
    const rowH = Array.from({ length: rows }, () => 0);
    for (const [id, { r }] of cell) rowH[r] = Math.max(rowH[r], heightOf(id));
    const rowY: number[] = [];
    let y = top;
    for (const h of rowH) {
      rowY.push(y);
      y += h + ROW_GAP;
    }
    const at = new Map<string, { x: number; y: number }>();
    for (const [id, { r, c }] of cell) at.set(id, { x: ZONE_PAD + c * (NODE_W + COL_GAP), y: rowY[r] });
    const h = rows === 0 ? top + NODE_H + ZONE_PAD : y - ROW_GAP + ZONE_PAD;
    return { w: 2 * ZONE_PAD + cols * NODE_W + (cols - 1) * COL_GAP, h, cols, at };
  };

  // Each box: one subnet is the box itself; more nest inside it, 24 in, 48 below its top, 24 apart, all as wide as
  // the widest. Kali in a box of nested subnets sits above them. A suggested subnet that is its box's whole content
  // puts its suggestion on a line under the label, so its hosts start lower; nested, the suggestion shares the label's
  // row.
  const local = new Map<string, Local>();
  for (const b of boxes) {
    if (b.members.length === 1) {
      const m = b.members[0];
      const g = gridOf(m, b.kali, 1, ZONE_TOP + (m.suggestions.length > 0 ? SUGGEST_ROW : 0));
      local.set(b.members[0].id, g);
      b.at.set(b.members[0].id, { x: 0, y: 0 });
      if (b.kali) b.at.set(KALI, g.at.get(KALI)!);
      b.w = g.w;
      b.h = g.h;
      continue;
    }
    const cols = Math.max(...b.members.map((m) => gridOf(m, false, 1).cols));
    let y = ZONE_TOP;
    if (b.kali) {
      b.at.set(KALI, { x: ZONE_PAD, y });
      y += kaliHeight + ROW_GAP;
    }
    let w = 0;
    for (const m of b.members) {
      const g = gridOf(m, false, cols);
      local.set(m.id, g);
      b.at.set(m.id, { x: ZONE_PAD, y });
      y += g.h + NEST_GAP;
      w = Math.max(w, g.w);
    }
    for (const m of b.members) local.get(m.id)!.w = w;
    b.w = w + 2 * ZONE_PAD;
    b.h = y - NEST_GAP + ZONE_PAD;
  }

  // Columns: boxes that share a subnet (a host that left for a segment, and the subnet it left) share one, stacked.
  // The rest take one each, left to right; a tunnel's zone with no segment goes in the column after its pivot's.
  const groupOf = new Map<Box, Box[]>(boxes.map((b) => [b, [b]]));
  const homeBox = new Map<string, Box>();
  for (const b of boxes) {
    for (const m of b.members) {
      const other = homeBox.get(m.cidr);
      homeBox.set(m.cidr, other ?? b);
      if (!other || groupOf.get(other) === groupOf.get(b)) continue;
      const merged = [...groupOf.get(other)!, ...groupOf.get(b)!];
      for (const x of merged) groupOf.set(x, merged);
    }
  }
  const groups = [...new Set(groupOf.values())].map((g) =>
    // A box holding a subnet whole goes above the boxes that hold only its hosts that left. Sorted in place: `groupOf`
    // hands out the same array.
    g.sort((a, b) => Number(a.members.every((m) => m.part)) - Number(b.members.every((m) => m.part)) || (a.order ?? Infinity) - (b.order ?? Infinity)),
  );
  const firstOrder = (g: Box[]) => Math.min(...g.map((b) => b.order ?? Infinity));
  const plain = groups.filter((g) => firstOrder(g) !== Infinity).sort((a, b) => firstOrder(a) - firstOrder(b));
  const column = new Map<Box[], number>();
  plain.forEach((g, i) => column.set(g, i));
  const groupOfMember = (id: string) => groupOf.get(boxOf.get(id)!)!;
  const colOf = (g: Box[], seen: Set<Box[]>): number => {
    const known = column.get(g);
    if (known !== undefined) return known;
    const pivotGroup = groupOfMember(memberOfHost.get(tunnelOf.get(g[0].members[0].id)!.viaHostId)!.id);
    const c = seen.has(pivotGroup) ? plain.length : colOf(pivotGroup, new Set([...seen, g])) + 1;
    column.set(g, c);
    return c;
  };
  const tunnelGroups = groups.filter((g) => firstOrder(g) === Infinity);
  for (const g of tunnelGroups) colOf(g, new Set([g]));
  const columns = Math.max(0, ...column.values()) + (column.size > 0 ? 1 : 0);
  const colX: number[] = [];
  let x = 0;
  for (let c = 0; c < columns; c++) {
    colX.push(x);
    const widest = Math.max(0, ...[...column].filter(([, cc]) => cc === c).flatMap(([g]) => g.map((b) => b.w)));
    x += widest + ZONE_GAP_X;
  }

  // Rows within a column: boxes at the top; a tunnel's zones stack 32 apart, centred on the tunnel's line out of its
  // pivot, pushed down past whatever is above them. A segment box reached only through a tunnel is centred on it too,
  // but never rises above the top of the map.
  const boxPos = new Map<Box, { x: number; y: number }>();
  const nodeLocal = (id: string) => {
    const m = memberOfHost.get(id)!;
    const b = boxOf.get(m.id)!;
    const p = boxPos.get(b);
    const off = b.at.get(m.id)!;
    const a = local.get(m.id)!.at.get(id)!;
    return { x: (p?.x ?? 0) + off.x + a.x, y: (p?.y ?? 0) + off.y + a.y };
  };
  const chipLine = (t: Tunnel) => nodeLocal(t.viaHostId).y + (size(t.viaHostId)?.chipY[t.id] ?? heightOf(t.viaHostId) - 22);
  const blockH = (bs: Box[]) => bs.reduce((s, b) => s + b.h, 0) + (bs.length - 1) * ZONE_GAP_Y;
  for (let c = 0; c < columns; c++) {
    const here = [...column].filter(([, cc]) => cc === c).map(([g]) => g);
    const blocks: { boxes: Box[]; top: number }[] = [];
    const byTunnel = new Map<Tunnel, Box[]>();
    for (const g of here) {
      const lead = g[0];
      const t = lead.members.every((m) => tunnelOf.has(m.id) && !m.part) ? tunnelOf.get(lead.members[0].id) : undefined;
      if (g.length === 1 && lead.segment === null && t) byTunnel.set(t, [...(byTunnel.get(t) ?? []), lead]);
      else if (g.length === 1 && lead.segment !== null && t) blocks.push({ boxes: g, top: Math.max(0, chipLine(t) - lead.h / 2) });
      else blocks.push({ boxes: g, top: 0 });
    }
    for (const [t, bs] of byTunnel) blocks.push({ boxes: bs, top: chipLine(t) - blockH(bs) / 2 });
    blocks.sort((a, b) => a.top - b.top);
    let floor = -Infinity;
    for (const b of blocks) {
      let y = Math.max(b.top, floor);
      for (const box of b.boxes) {
        boxPos.set(box, { x: colX[c], y });
        y += box.h + ZONE_GAP_Y;
      }
      floor = y;
    }
  }
  // Segment boxes that stand alone at the top of their column line up: each as tall as the tallest.
  const row = boxes.filter((b) => b.segment !== null && groupOf.get(b)!.length === 1 && boxPos.get(b)!.y === 0 &&
    [...column].filter(([, cc]) => cc === column.get(groupOf.get(b)!)).length === 1);
  if (row.length > 1) {
    const tallest = Math.max(...row.map((b) => b.h));
    for (const b of row) {
      b.h = tallest;
      if (b.members.length === 1) local.get(b.members[0].id)!.h = tallest;
    }
  }

  // Nodes at their subnet's place.
  const nodes: MapNode[] = [];
  const nodeAt = new Map<string, MapNode>();
  for (const m of members) {
    for (const id of m.hostIds) {
      const o = pathOf.get(id);
      const n: MapNode = { host: byId.get(id)!, ...nodeLocal(id), zoneId: m.id, node: o?.node ?? null, parentId: o?.parentId ?? null };
      nodes.push(n);
      nodeAt.set(id, n);
    }
  }

  // Kali: in the Public network when there is one. Otherwise 40 left of the first box, its line centred on its first
  // hops' lines; with no hops, on the first box.
  let kali: { x: number; y: number };
  if (kaliBox) {
    const p = boxPos.get(kaliBox)!;
    const a = kaliBox.at.get(KALI)!;
    kali = { x: p.x + a.x, y: p.y + a.y };
  } else {
    const first = plain[0]?.[0] ?? tunnelGroups[0]?.[0];
    const rootYs = path.roots.map((r) => nodeAt.get(r.host.id)!.y + LINE_Y);
    const kaliY = rootYs.length > 0
      ? (Math.min(...rootYs) + Math.max(...rootYs)) / 2 - LINE_Y
      : first ? boxPos.get(first)!.y + first.h / 2 - kaliHeight / 2 : 0;
    kali = { x: first ? -KALI_GAP - KALI_W : 0, y: kaliY };
  }

  // Shift everything so the world starts at 0,0.
  const rects = [
    ...boxes.map((b) => ({ ...boxPos.get(b)!, w: b.w, h: b.h })),
    { x: kali.x, y: kali.y, w: KALI_W, h: kaliHeight },
  ];
  const minX = Math.min(...rects.map((b) => b.x));
  const minY = Math.min(...rects.map((b) => b.y));
  const width = Math.max(...rects.map((b) => b.x + b.w)) - minX;
  const height = Math.max(...rects.map((b) => b.y + b.h)) - minY;
  for (const p of [...boxPos.values(), ...nodes, kali]) {
    p.x -= minX;
    p.y -= minY;
  }

  // Zones, as drawn: each subnet (or part) at its place in its box; boxes of more than one subnet as segments.
  const zoneAt = (m: Member) => {
    const b = boxOf.get(m.id)!;
    const p = boxPos.get(b)!;
    const off = b.at.get(m.id)!;
    return { x: p.x + off.x, y: p.y + off.y, w: local.get(m.id)!.w, h: local.get(m.id)!.h };
  };

  // Edges: a hop out of the parent's right edge into the child's left edge; a tunnel out of its pivot's chip into
  // each of its zones' left edge at the middle, its spine in the gap left of the zone's box.
  const edges: MapEdge[] = [];
  for (const n of nodes) {
    if (!n.parentId || !n.node) continue;
    const from = n.parentId === KALI ? { x: kali.x + KALI_W, y: kali.y } : nodeAt.get(n.parentId)!;
    const fx = from.x + (n.parentId === KALI ? 0 : NODE_W);
    const d = elbow(fx, from.y + LINE_Y, fx + SPINE, n.x, n.y + LINE_Y);
    edges.push({ id: `hop:${n.host.id}`, kind: n.node.recorded ? "hop" : "unrecorded", d });
  }
  const tunnelZones = members.filter((m) => tunnelOf.has(m.id)).sort((a, b) => byAddress(a.cidr, b.cidr));
  for (const m of tunnelZones) {
    const z = zoneAt(m);
    const spine = boxPos.get(boxOf.get(m.id)!)!.x - ZONE_GAP_X / 2;
    for (const t of tunnelsInto.get(m.id)!) {
      const pivot = nodeAt.get(t.viaHostId)!;
      const d = elbow(pivot.x + NODE_W, chipLine(t), spine, z.x, z.y + z.h / 2);
      edges.push({ id: `tunnel:${t.id}:${m.id}`, kind: "tunnel", d, status: t.status });
    }
  }

  const colOfZone = (id: string) => column.get(groupOf.get(boxOf.get(id)!)!)!;
  const zones: MapZone[] = members
    .map((m) => {
      const t = tunnelOf.get(m.id);
      return {
        id: m.id, cidr: m.cidr === NO_IP ? null : m.cidr, ...zoneAt(m), hostIds: m.hostIds,
        via: t ? { tunnelId: t.id, pivotId: t.viaHostId } : null,
        tunnels: (tunnelsInto.get(m.id) ?? []).map((x) => ({ tunnelId: x.id, pivotId: x.viaHostId })),
        segment: m.segment, nested: boxOf.get(m.id)!.members.length > 1, part: m.part,
        name: m.part ? null : stored.get(m.cidr)?.name ?? null,
        own: m.part ? null : stored.get(m.cidr)?.segment ?? null,
        inherited: m.cidr === NO_IP ? null : inheritedSegment(m.cidr, subnets),
        suggestions: m.suggestions,
      };
    })
    .sort((a, b) => colOfZone(a.id) - colOfZone(b.id) || a.y - b.y);
  const segments: MapSegment[] = boxes
    .filter((b) => b.segment !== null && b.members.length > 1)
    .map((b) => {
      // A suggested name alone (AD) leaves the subnet's segment as set: it counts as set.
      const suggested = b.members.filter((m) => m.suggestions.some((x) => x.segment !== null)).length;
      return { segment: b.segment!, ...boxPos.get(b)!, w: b.w, h: b.h, subnets: b.members.length - suggested, suggested };
    });
  return { kali, zones, segments, nodes, edges, width, height };
}

/**
 * The edges on a host's way back to Kali: each hop up its chain, and every tunnel into a zone on it. A host in a
 * tunnel's zone with no hop of its own is reached through the tunnel, so the way runs on from each pivot. Hovering a
 * node lights these and fades the rest.
 */
export function pathBack(map: NetworkMap, hostId: string): Set<string> {
  const lit = new Set<string>();
  const nodeOf = new Map(map.nodes.map((n) => [n.host.id, n]));
  const zoneOf = new Map(map.zones.map((z) => [z.id, z]));
  const seen = new Set<string>();
  const todo = [hostId];
  while (todo.length > 0) {
    const cur = nodeOf.get(todo.pop()!);
    if (!cur || seen.has(cur.host.id)) continue;
    seen.add(cur.host.id);
    // In a tunnel's zone: the tunnels in light up. With no hop of its own, the way back runs on through each pivot.
    for (const t of zoneOf.get(cur.zoneId)?.tunnels ?? []) {
      lit.add(`tunnel:${t.tunnelId}:${cur.zoneId}`);
      if (!cur.parentId) todo.push(t.pivotId);
    }
    if (!cur.parentId) continue;
    lit.add(`hop:${cur.host.id}`);
    if (cur.parentId !== "kali") todo.push(cur.parentId);
  }
  return lit;
}
