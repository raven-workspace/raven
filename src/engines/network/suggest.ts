import type { Host } from "../../types/host";
import type { Hop, Subnet, Tunnel, TunnelKind } from "../../types/network";
import { ipToInt } from "../parse/scope";
import { NO_IP, tunnelSubnets, zoneOf } from "./map";
import { isPublic, storedSegment } from "./segments";

/*
 * Segment suggestions (design spec §5.2): DMZ and Internal are only ever suggested, never set without Accept, because
 * no address says which one a private subnet is. This engine reads the path, the second source: a subnet that answers
 * only through a pivot is suggested Internal, and the pivot that is its only way in, reachable from Kali and
 * dual-homed into it, is suggested DMZ on its own. Hosts that answer from Kali with nothing behind them get nothing.
 * The scope (the first source) sets segments up front and needs no Accept (`scopeSegments`).
 */

/** Where a suggestion comes from. Only the path is read so far. */
export type SuggestionSource = "path";

export interface SegmentSuggestion {
  /** The subnet as the map draws it: the one suggested, or the one the suggested host sits in. */
  cidr: string;
  /** Set when the suggestion is for this one host (a host segment), not its whole subnet. */
  hostId: string | null;
  segment: "dmz" | "internal";
  source: SuggestionSource;
  /** One short line for the label ("only via web-ext01"). */
  reason: string;
  /** Everything the suggestion rests on, for the reason's tooltip. */
  evidence: string[];
}

export interface SuggestInput {
  hosts: Host[];
  hops: Hop[];
  tunnels: Tunnel[];
  /** What the user set on subnets: a subnet with a segment (`none` included, which is how a dismissal is kept) gets none suggested. */
  subnets: Subnet[];
}

const TUNNEL_KIND: Record<TunnelKind, string> = { ligolo: "Ligolo", chisel: "Chisel", ssh: "SSH", socks: "SOCKS", other: "A" };

/** A host by its short name ("web-ext01", not "web-ext01.northwind.local"), else its IP. */
function nameOf(h: Host): string {
  if (!h.name || /^\d{1,3}(\.\d{1,3}){3}$/.test(h.name)) return h.name || h.ip || h.id;
  return h.name.split(".")[0] || h.name;
}

/** "a", "a and b", or "a, b and c". */
function list(xs: string[]): string {
  return xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/** The suggestions the path makes: subnets first, in address order, then hosts. */
export function suggestSegments({ hosts, hops, tunnels, subnets }: SuggestInput): SegmentSuggestion[] {
  const byId = new Map(hosts.map((h) => [h.id, h]));
  const tsubs = tunnelSubnets(tunnels.filter((t) => byId.has(t.viaHostId)));
  const subnetOf = new Map(hosts.map((h) => [h.id, zoneOf(h.ip, tsubs)]));
  const cidrs = [...new Set([...tsubs.map((s) => s.cidr), ...subnetOf.values()])].filter((c) => c !== NO_IP);
  cidrs.sort((a, b) => {
    const [ia, pa] = a.split("/");
    const [ib, pb] = b.split("/");
    return ipToInt(ia)! - ipToInt(ib)! || Number(pa) - Number(pb);
  });
  const valid = hops.filter((h) => byId.has(h.toHostId) && (h.fromHostId === null || byId.has(h.fromHostId)));
  const fromKali = new Set(valid.filter((h) => h.fromHostId === null).map((h) => h.toHostId));
  const name = (id: string) => nameOf(byId.get(id)!);

  const out: SegmentSuggestion[] = [];
  /** Each pivot that is some subnet's only way in, with those subnets. */
  const onlyWayInto = new Map<string, string[]>();
  for (const cidr of cidrs) {
    if (isPublic(cidr)) continue;
    // Behind a pivot only when nothing in it answers from Kali, and something leads in from outside it.
    if (hosts.some((h) => subnetOf.get(h.id) === cidr && fromKali.has(h.id))) continue;
    const tunnelsIn = tsubs.filter((s) => s.cidr === cidr && subnetOf.get(s.tunnel.viaHostId) !== cidr).map((s) => s.tunnel);
    const hopsIn = valid.filter((h) => h.fromHostId !== null && subnetOf.get(h.toHostId) === cidr && subnetOf.get(h.fromHostId) !== cidr);
    const pivots = [...new Set([...tunnelsIn.map((t) => t.viaHostId), ...hopsIn.map((h) => h.fromHostId!)])]
      .sort((a, b) => name(a).localeCompare(name(b)));
    if (pivots.length === 0) continue;
    if (pivots.length === 1) onlyWayInto.set(pivots[0], [...(onlyWayInto.get(pivots[0]) ?? []), cidr]);
    // A subnet with any segment of its own, or one a wider range gives it, is settled.
    if (subnets.some((s) => s.cidr === cidr && s.segment) || storedSegment(cidr, subnets) !== null) continue;
    out.push({
      cidr, hostId: null, segment: "internal", source: "path",
      reason: pivots.length <= 2 ? `only via ${list(pivots.map(name))}` : `only via ${pivots.length} pivots`,
      evidence: [
        "no host here answers from Kali",
        ...tunnelsIn.map((t) => `${TUNNEL_KIND[t.kind]} tunnel through ${name(t.viaHostId)}`),
        ...hopsIn.map((h) => `hop into ${name(h.toHostId)} from ${name(h.fromHostId!)}`),
      ],
    });
  }

  for (const [pivotId, behind] of onlyWayInto) {
    const pivot = byId.get(pivotId)!;
    if (!fromKali.has(pivotId) || pivot.segment || pivot.segmentDismissedAt) continue;
    const dual = behind.filter((c) => pivot.dualHomed || tsubs.some((s) => s.cidr === c && s.tunnel.viaHostId === pivotId));
    if (dual.length === 0) continue;
    const own = subnetOf.get(pivotId)!;
    if (own === NO_IP || storedSegment(own, subnets) === "dmz") continue;
    out.push({
      cidr: own, hostId: pivotId, segment: "dmz", source: "path",
      reason: dual.length === 1 ? `only way into ${dual[0]}` : `only way into ${dual.length} subnets`,
      evidence: ["answers from Kali", `dual-homed into ${list(dual)}`, `the only way into ${list(dual)}`],
    });
  }
  return out;
}
