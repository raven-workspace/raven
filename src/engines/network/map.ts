import type { Host } from "../../types/host";
import type { Tunnel } from "../../types/network";
import { ipToInt, networkOf, parseCidr } from "../parse/scope";
import type { NetworkPath, PathNode } from "./path";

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
/** Between zones left to right. */
const ZONE_GAP_X = 64;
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
  nodes: MapNode[];
  edges: MapEdge[];
  width: number;
  height: number;
}

export interface MapInput {
  hosts: Host[];
  tunnels: Tunnel[];
  path: NetworkPath;
  /** A host node's measured size; NODE_H and no chips until measured. */
  size: (hostId: string) => NodeSize | undefined;
  kaliHeight: number;
}

const NO_IP = "none";

interface Subnet { cidr: string; base: number; mask: number; prefix: number; tunnel: Tunnel }

/** A tunnel's subnets that parse, as normalised CIDRs, in the tunnels' creation order. */
function tunnelSubnets(tunnels: Tunnel[]): Subnet[] {
  const out: Subnet[] = [];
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
export function zoneOf(ip: string | null, subnets: Subnet[]): string {
  const n = ip ? ipToInt(ip) : null;
  if (n === null) return NO_IP;
  let best: Subnet | undefined;
  for (const s of subnets) if (((n & s.mask) >>> 0) === s.base && (!best || s.prefix > best.prefix)) best = s;
  return best ? best.cidr : networkOf(ip!, 24);
}

/** Orders CIDRs by address, then prefix; `none` last. */
function byAddress(a: string, b: string): number {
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

/** Builds the map: zones, then each zone's grid, then zones into columns, then Kali and the edges. */
export function layoutMap({ hosts, tunnels, path, size, kaliHeight }: MapInput): NetworkMap {
  const byId = new Map(hosts.map((h) => [h.id, h]));
  const subnets = tunnelSubnets(tunnels.filter((t) => byId.has(t.viaHostId)));
  const heightOf = (id: string) => size(id)?.height || NODE_H;

  // Every path node, in hop order (depth first), with its parent.
  const order: { node: PathNode; parentId: string }[] = [];
  const walk = (n: PathNode, parentId: string) => {
    order.push({ node: n, parentId });
    for (const c of n.children) walk(c, n.host.id);
  };
  for (const r of path.roots) walk(r, "kali");
  const pathOf = new Map(order.map((o) => [o.node.host.id, o]));
  const reachedAt = (id: string) => {
    const n = pathOf.get(id)?.node;
    if (!n) return Infinity;
    return n.hop?.at ?? Math.min(Infinity, ...n.children.map((c) => c.hop?.at ?? Infinity));
  };

  // Zones: every tunnel subnet (even with no hosts yet), then each host's.
  const zoneHosts = new Map<string, string[]>();
  const tunnelsInto = new Map<string, Tunnel[]>();
  for (const s of subnets) {
    if (!zoneHosts.has(s.cidr)) zoneHosts.set(s.cidr, []);
    const into = tunnelsInto.get(s.cidr) ?? [];
    if (!into.includes(s.tunnel)) tunnelsInto.set(s.cidr, [...into, s.tunnel]);
  }
  const zoneOfHost = new Map<string, string>();
  for (const h of hosts) {
    const z = zoneOf(h.ip, subnets);
    zoneOfHost.set(h.id, z);
    if (!zoneHosts.has(z)) zoneHosts.set(z, []);
    zoneHosts.get(z)!.push(h.id);
  }
  // A tunnel subnet that holds its own pivot is just where the pivot sits: no tunnel into it. Of the rest, the oldest
  // tunnel places the zone and names it; every one draws its edge.
  const tunnelOf = new Map<string, Tunnel>();
  for (const [z, ts] of tunnelsInto) {
    const into = ts.filter((t) => zoneOfHost.get(t.viaHostId) !== z);
    if (into.length === 0) tunnelsInto.delete(z);
    else {
      tunnelsInto.set(z, into);
      tunnelOf.set(z, into[0]);
    }
  }

  // Each zone's grid: reached hosts by hop depth inside the zone (a host's first child shares its row), then hosts
  // with no hop yet in the next free cells, reading order.
  interface Local { w: number; h: number; at: Map<string, { x: number; y: number }> }
  const local = new Map<string, Local>();
  for (const [z, ids] of zoneHosts) {
    const inZone = new Set(ids);
    const cell = new Map<string, { r: number; c: number }>();
    const taken = new Set<string>();
    let rows = 0;
    let cols = 1;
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
    for (const { node, parentId } of order) {
      if (!inZone.has(node.host.id) || (parentId !== "kali" && inZone.has(parentId))) continue;
      row = place(node, row, 0);
    }
    const ipKey = (id: string) => ipToInt(byId.get(id)!.ip ?? "") ?? Infinity;
    const loose = ids
      .filter((id) => !pathOf.has(id))
      .sort((a, b) => ipKey(a) - ipKey(b) || byId.get(a)!.name.localeCompare(byId.get(b)!.name));
    let free = 0;
    for (const id of loose) {
      while (taken.has(`${Math.floor(free / cols)},${free % cols}`)) free++;
      put(id, Math.floor(free / cols), free % cols);
      free++;
    }
    const rowH = Array.from({ length: rows }, () => 0);
    for (const [id, { r }] of cell) rowH[r] = Math.max(rowH[r], heightOf(id));
    const rowY: number[] = [];
    let y = ZONE_TOP;
    for (const h of rowH) {
      rowY.push(y);
      y += h + ROW_GAP;
    }
    const at = new Map<string, { x: number; y: number }>();
    for (const [id, { r, c }] of cell) at.set(id, { x: ZONE_PAD + c * (NODE_W + COL_GAP), y: rowY[r] });
    const h = rows === 0 ? ZONE_TOP + NODE_H + ZONE_PAD : y - ROW_GAP + ZONE_PAD;
    local.set(z, { w: 2 * ZONE_PAD + cols * NODE_W + (cols - 1) * COL_GAP, h, at });
  }

  // Columns: zones that are no tunnel's take one each, left to right in the order first reached; a tunnel's zones go
  // in the column after the zone holding its pivot.
  const firstReach = (z: string) => Math.min(Infinity, ...zoneHosts.get(z)!.map(reachedAt));
  const plain = [...zoneHosts.keys()].filter((z) => !tunnelOf.has(z)).sort((a, b) => firstReach(a) - firstReach(b) || byAddress(a, b));
  const column = new Map<string, number>();
  plain.forEach((z, i) => column.set(z, i));
  const colOf = (z: string, seen: Set<string>): number => {
    const known = column.get(z);
    if (known !== undefined) return known;
    const pivotZone = zoneOfHost.get(tunnelOf.get(z)!.viaHostId)!;
    const c = seen.has(pivotZone) ? plain.length : colOf(pivotZone, new Set([...seen, z])) + 1;
    column.set(z, c);
    return c;
  };
  const tunnelZones = [...tunnelOf.keys()].sort(byAddress);
  for (const z of tunnelZones) colOf(z, new Set([z]));
  const columns = Math.max(0, ...[...column.values()].map((c) => c + 1));
  const colX: number[] = [];
  let x = 0;
  for (let c = 0; c < columns; c++) {
    colX.push(x);
    const widest = Math.max(0, ...[...column].filter(([, cc]) => cc === c).map(([z]) => local.get(z)!.w));
    x += widest + ZONE_GAP_X;
  }

  // Rows within a column: zones that are no tunnel's at the top; a tunnel's zones stack 32 apart, centred on the
  // tunnel's line out of its pivot, pushed down past whatever is above them.
  const pos = new Map<string, { x: number; y: number }>();
  const chipLine = (t: Tunnel) => {
    const pz = zoneOfHost.get(t.viaHostId)!;
    const p = pos.get(pz);
    const at = local.get(pz)!.at.get(t.viaHostId)!;
    const s = size(t.viaHostId);
    return (p?.y ?? 0) + at.y + (s?.chipY[t.id] ?? heightOf(t.viaHostId) - 22);
  };
  for (let c = 0; c < columns; c++) {
    const here = [...column].filter(([, cc]) => cc === c).map(([z]) => z);
    const blocks: { zones: string[]; top: number }[] = [];
    for (const z of plain) if (column.get(z) === c) blocks.push({ zones: [z], top: 0 });
    const byTunnel = new Map<Tunnel, string[]>();
    for (const z of tunnelZones) {
      if (!here.includes(z)) continue;
      const t = tunnelOf.get(z)!;
      byTunnel.set(t, [...(byTunnel.get(t) ?? []), z]);
    }
    for (const [t, zs] of byTunnel) {
      const height = zs.reduce((s, z) => s + local.get(z)!.h, 0) + (zs.length - 1) * ZONE_GAP_Y;
      blocks.push({ zones: zs, top: chipLine(t) - height / 2 });
    }
    blocks.sort((a, b) => a.top - b.top);
    let floor = -Infinity;
    for (const b of blocks) {
      let y = Math.max(b.top, floor);
      for (const z of b.zones) {
        pos.set(z, { x: colX[c], y });
        y += local.get(z)!.h + ZONE_GAP_Y;
      }
      floor = y;
    }
  }

  // Nodes at their zone's place.
  const nodes: MapNode[] = [];
  const nodeAt = new Map<string, MapNode>();
  for (const [z, ids] of zoneHosts) {
    const p = pos.get(z)!;
    for (const id of ids) {
      const a = local.get(z)!.at.get(id)!;
      const o = pathOf.get(id);
      const n: MapNode = { host: byId.get(id)!, x: p.x + a.x, y: p.y + a.y, zoneId: z, node: o?.node ?? null, parentId: o?.parentId ?? null };
      nodes.push(n);
      nodeAt.set(id, n);
    }
  }

  // Kali, 40 left of the first zone, its line centred on its first hops' lines; with no hops, on the first zone.
  const firstZone = plain[0] ?? tunnelZones[0];
  const rootYs = path.roots.map((r) => nodeAt.get(r.host.id)!.y + LINE_Y);
  const kaliY = rootYs.length > 0
    ? (Math.min(...rootYs) + Math.max(...rootYs)) / 2 - LINE_Y
    : firstZone ? pos.get(firstZone)!.y + local.get(firstZone)!.h / 2 - kaliHeight / 2 : 0;
  const kali = { x: firstZone ? -KALI_GAP - KALI_W : 0, y: kaliY };

  // Shift everything so the world starts at 0,0.
  const boxes = [
    ...[...pos].map(([z, p]) => ({ ...p, w: local.get(z)!.w, h: local.get(z)!.h })),
    { x: kali.x, y: kali.y, w: KALI_W, h: kaliHeight },
  ];
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const width = Math.max(...boxes.map((b) => b.x + b.w)) - minX;
  const height = Math.max(...boxes.map((b) => b.y + b.h)) - minY;
  for (const p of [...pos.values(), ...nodes, kali]) {
    p.x -= minX;
    p.y -= minY;
  }

  // Edges: a hop out of the parent's right edge into the child's left edge; a tunnel out of its pivot's chip into
  // each of its zones' left edge at the middle.
  const edges: MapEdge[] = [];
  for (const n of nodes) {
    if (!n.parentId || !n.node) continue;
    const from = n.parentId === "kali" ? { x: kali.x + KALI_W, y: kali.y } : nodeAt.get(n.parentId)!;
    const fx = from.x + (n.parentId === "kali" ? 0 : NODE_W);
    const d = elbow(fx, from.y + LINE_Y, fx + SPINE, n.x, n.y + LINE_Y);
    edges.push({ id: `hop:${n.host.id}`, kind: n.node.recorded ? "hop" : "unrecorded", d });
  }
  for (const z of tunnelZones) {
    const zp = pos.get(z)!;
    const zl = local.get(z)!;
    for (const t of tunnelsInto.get(z)!) {
      const pivot = nodeAt.get(t.viaHostId)!;
      const d = elbow(pivot.x + NODE_W, chipLine(t), zp.x - ZONE_GAP_X / 2, zp.x, zp.y + zl.h / 2);
      edges.push({ id: `tunnel:${t.id}:${z}`, kind: "tunnel", d, status: t.status });
    }
  }

  const zones: MapZone[] = [...zoneHosts.keys()]
    .sort((a, b) => column.get(a)! - column.get(b)! || pos.get(a)!.y - pos.get(b)!.y)
    .map((z) => {
      const t = tunnelOf.get(z);
      return {
        id: z, cidr: z === NO_IP ? null : z, ...pos.get(z)!, w: local.get(z)!.w, h: local.get(z)!.h,
        hostIds: zoneHosts.get(z)!,
        via: t ? { tunnelId: t.id, pivotId: t.viaHostId } : null,
        tunnels: (tunnelsInto.get(z) ?? []).map((x) => ({ tunnelId: x.id, pivotId: x.viaHostId })),
      };
    });
  return { kali, zones, nodes, edges, width, height };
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
