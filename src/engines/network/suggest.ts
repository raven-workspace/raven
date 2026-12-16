import type { Host } from "../../types/host";
import type { LogEntry } from "../../types/log";
import type { Service } from "../../types/service";
import type { Hop, NatReaddress, Subnet, Tunnel, TunnelKind } from "../../types/network";
import { shortHostLabel } from "../../lib/hostName";
import { loggedInterfaces, type NetInterface } from "../facts/interfaces";
import { loggedAdSubnets } from "../parse/adSubnets";
import { loggedTraceroutes, type LoggedTraceroute } from "../parse/traceroute";
import { ipInScope, networkOf } from "../parse/scope";
import { NO_IP, byAddress, tunnelSubnets, zoneOf, type TunnelSubnet } from "./map";
import { SEGMENT_SHORT, isPublic, storedSegment } from "./segments";

/*
 * Segment suggestions (design spec §5.2): DMZ and Internal are only ever suggested, never set without Accept, because
 * no address says which one a private subnet is. The scope (the first source) sets segments up front and needs no
 * Accept (`scopeSegments`). This engine reads the next sources, strongest first:
 * - the path: a subnet that answers only through a pivot is suggested Internal, and the pivot that is its only way in,
 *   reachable from Kali and dual-homed into it, is suggested DMZ on its own. Hosts that answer from Kali with nothing
 *   behind them get nothing.
 * - NAT: a host reached on a public address whose logged interfaces show one private address puts that address's
 *   subnet in the DMZ, and Accept moves the host there with the public address as its published one.
 * - AD sites and subnets: a subnet object's description suggests the subnet's name, and its segment when it says
 *   "DMZ" or "internal".
 * A weaker source never suggests what a stronger one settles: its lines join the stronger suggestion's evidence.
 * Hostnames, domain membership, traceroute hops and the service mix are hints only (`hostHints`): listed in a
 * suggestion's evidence, whichever way they point, but they never make, remove or change one.
 */

/** Where a suggestion comes from. */
export type SuggestionSource = "path" | "nat" | "ad";

export interface SegmentSuggestion {
  /** The subnet as the map draws it: the one suggested, or the one the suggested host sits in. */
  cidr: string;
  /** Set when the suggestion is for this one host (a host segment), not its whole subnet. */
  hostId: string | null;
  /** The segment suggested; null when only a name is (AD). */
  segment: "dmz" | "internal" | null;
  /** AD: the name suggested for the subnet, which Accept sets with the segment. Absent when none is. */
  name?: string;
  source: SuggestionSource;
  /** One short line for the label ("only via web-ext01"). */
  reason: string;
  /** Everything the suggestion rests on, for the reason's tooltip. */
  evidence: string[];
  /** NAT: the hosts Accept also moves into the subnet, each to its private address. Absent for other sources. */
  readdress?: NatReaddress[];
  /**
   * NAT: the hosts whose own DMZ suggestion from the path this one replaced. Dismiss dismisses them too, so the path's
   * suggestion doesn't come back on them. Absent when it replaced none.
   */
  replaces?: string[];
}

export interface SuggestInput {
  hosts: Host[];
  hops: Hop[];
  tunnels: Tunnel[];
  /**
   * What the user set on subnets: a subnet with a segment (`none` included, which is how a dismissal is kept) gets none
   * suggested, and one with a name, or its suggested name dismissed, gets no name suggested.
   */
  subnets: Subnet[];
  /**
   * The log, for the interfaces each host's logged output shows (NAT), the AD subnet objects it shows (AD) and the
   * traceroutes to each host (a hint).
   */
  entries?: LogEntry[];
  /** Every service in the engagement, for the service-mix hints (`hostHints`). */
  services?: Service[];
  /** The engagement's domain, for reading which host a traceroute's shell label names (`web02.example.test`). */
  domain?: string;
}

const TUNNEL_KIND: Record<TunnelKind, string> = { ligolo: "Ligolo", chisel: "Chisel", ssh: "SSH", socks: "SOCKS", other: "A" };

/** "a", "a and b", or "a, b and c". */
function list(xs: string[]): string {
  return xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/**
 * The suggestions the sources make: the path's subnets first, in address order, then its hosts, then NAT's subnets in
 * address order, then AD's in address order.
 */
export function suggestSegments({ hosts, hops, tunnels, subnets, entries = [], services = [], domain = "" }: SuggestInput): SegmentSuggestion[] {
  const byId = new Map(hosts.map((h) => [h.id, h]));
  const tsubs = tunnelSubnets(tunnels.filter((t) => byId.has(t.viaHostId)));
  const subnetOf = new Map(hosts.map((h) => [h.id, zoneOf(h.ip, tsubs)]));
  const cidrs = [...new Set([...tsubs.map((s) => s.cidr), ...subnetOf.values()])].filter((c) => c !== NO_IP).sort(byAddress);
  const valid = hops.filter((h) => byId.has(h.toHostId) && (h.fromHostId === null || byId.has(h.fromHostId)));
  const fromKali = new Set(valid.filter((h) => h.fromHostId === null).map((h) => h.toHostId));
  const name = (id: string) => shortHostLabel(byId.get(id)!);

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
    // Dual-homed into the subnet: the host is marked so, or a tunnel through it leads there.
    const tunnelled = (c: string) => tsubs.some((s) => s.cidr === c && s.tunnel.viaHostId === pivotId);
    const into = behind.filter((c) => pivot.dualHomed || tunnelled(c));
    if (into.length === 0) continue;
    const own = subnetOf.get(pivotId)!;
    if (own === NO_IP || storedSegment(own, subnets) === "dmz") continue;
    // Say only what is known: "dual-homed" when the host is marked so, else the tunnel that shows it.
    const how = pivot.dualHomed ? [`dual-homed into ${list(into)}`] : [`a tunnel through it into ${list(into)}`];
    out.push({
      cidr: own, hostId: pivotId, segment: "dmz", source: "path",
      reason: into.length === 1 ? `only way into ${into[0]}` : `only way into ${into.length} subnets`,
      evidence: ["answers from Kali", ...how, `the only way into ${list(into)}`],
    });
  }
  const nat = natSuggestions({ hosts, valid, tsubs, entries, subnets, stronger: out });
  // A host NAT moves needs no segment of its own from the path: both say DMZ, and NAT's carries its evidence.
  const moved = new Set(nat.flatMap((s) => s.readdress ?? []).map((r) => r.hostId));
  const stronger = [...out.filter((s) => !s.hostId || !moved.has(s.hostId)), ...nat];
  const onMap = new Set([...cidrs, ...nat.map((s) => s.cidr)]);
  const suggested = new Set(stronger.filter((s) => s.hostId === null).map((s) => s.cidr));
  const ad = adSuggestions({ onMap, entries, subnets, suggested });
  // Where the path or NAT suggests the subnet, AD's line joins its evidence and AD's name rides on it.
  const joined = stronger.map((s) => {
    const join = s.hostId === null ? ad.joins.get(s.cidr) : undefined;
    return join ? { ...s, evidence: [...s.evidence, join.line], ...(join.name ? { name: join.name } : {}) } : s;
  });
  // Last, the hints of the hosts each suggestion covers join its evidence: they never make or change one.
  const traces = loggedTraceroutes(entries, hosts, domain);
  const hints = new Map(hosts.map((h) => [h.id, hostHints(h, services, traces, byId)]));
  const covered = (s: SegmentSuggestion) => s.hostId !== null
    ? [byId.get(s.hostId)!]
    : hosts.filter((h) => subnetOf.get(h.id) === s.cidr || s.readdress?.some((r) => r.hostId === h.id));
  return [...joined, ...ad.added].map((s) => {
    const lines = hintLines(covered(s).flatMap((h) => hints.get(h.id)!));
    return lines.length > 0 ? { ...s, evidence: [...s.evidence, ...lines] } : s;
  });
}

/** Ports a domain member answers on: Kerberos, LDAP, SMB, RDP and MSSQL (owner, 2026-12-08). */
const DOMAIN_PORTS = new Set([88, 389, 445, 3389, 1433]);
/** Ports a host faces the internet on: SMTP, DNS, HTTP(S), IKE, OpenVPN and IPsec NAT-T (owner, 2026-12-08). */
const INTERNET_PORTS = new Set([25, 53, 80, 443, 500, 1194, 4500]);

/** What a hint rests on: the order hints are listed in (the spec's), and how several hosts with the same one are summarised. */
type HintKind = "hostname" | "adSet" | "traceroute" | "domainPorts" | "internetPorts";
interface Hint {
  kind: HintKind;
  /** The segment the hint points to; null for a traceroute, which points to none. */
  segment: "dmz" | "internal" | null;
  host: Host;
  /** The hint for this host alone ("dc01: in the AD set, reads as Internal"). */
  line: string;
  /** A traceroute's source, for its order: "" for Kali (first), else the pivot's name. */
  from?: string;
}
const HINT_ORDER: HintKind[] = ["hostname", "adSet", "traceroute", "domainPorts", "internetPorts"];
/** Hosts with the same hint, from this many up, are summarised in one line rather than listed one by one. */
const SUMMARISE_FROM = 3;
const SUMMARY: Record<Exclude<HintKind, "traceroute">, (n: number, segment: string) => string> = {
  hostname: (n, seg) => `${n} hosts' hostnames read as ${seg}`,
  adSet: (n, seg) => `${n} hosts in the AD set, read as ${seg}`,
  domainPorts: (n, seg) => `${n} hosts with domain ports open, read as ${seg}`,
  internetPorts: (n, seg) => `${n} hosts with only internet-facing ports, read as ${seg}`,
};

/**
 * A host's hints (design spec §5.2: "Hostnames, domain membership, traceroute hops and the service mix are hints only";
 * owner, 2026-12-08). Its hostname reads as DMZ when it holds "dmz", and as Internal when "internal" or "int" is a whole
 * part of it (split on ".", "-" and "_"); both, or neither, read as nothing. A host in the AD set, or with any domain
 * port open, reads as Internal; failing that, one whose open ports are all internet-facing reads as DMZ; any other mix
 * reads as nothing. Only `open` ports count, as for the AD set. Each logged traceroute to it, the latest from each
 * source (Kali or a pivot), is a neutral line naming its source, hop count and first hop, pointing to no segment: a
 * direction rule would misfire on every VPN lab, whose first hop is the VPN gateway's private address (owner,
 * 2026-12-11).
 */
function hostHints(h: Host, services: Service[], traces: LoggedTraceroute[], byId: Map<string, Host>): Hint[] {
  const out: Hint[] = [];
  const short = shortHostLabel(h);
  const name = h.name.toLowerCase();
  const dmz = name.includes("dmz");
  const internal = name.split(/[._-]/).some((p) => p === "internal" || p === "int");
  if (dmz !== internal) {
    const segment = dmz ? "dmz" : "internal";
    const which = h.name === short ? "hostname" : `hostname ${h.name}`;
    out.push({ kind: "hostname", segment, host: h, line: `${short}: ${which} reads as ${SEGMENT_SHORT[segment]}` });
  }
  const ports = [...new Set(services.filter((s) => s.hostId === h.id && s.state === "open").map((s) => s.port))].sort((a, b) => a - b);
  const domain = ports.filter((p) => DOMAIN_PORTS.has(p));
  if (h.adSetEffective) {
    out.push({ kind: "adSet", segment: "internal", host: h, line: `${short}: in the AD set, reads as Internal` });
  } else if (domain.length > 0) {
    out.push({ kind: "domainPorts", segment: "internal", host: h, line: `${short}: ${list(domain.map(String))} open, reads as Internal` });
  } else if (ports.length > 0 && ports.every((p) => INTERNET_PORTS.has(p))) {
    out.push({ kind: "internetPorts", segment: "dmz", host: h, line: `${short}: only internet-facing ports (${ports.join(", ")}), reads as DMZ` });
  }
  for (const t of traces.filter((x) => x.hostId === h.id)) {
    const from = t.fromHostId === null ? "Kali" : shortHostLabel(byId.get(t.fromHostId)!);
    const via = t.firstHop ? ` via ${t.firstHop}` : "";
    const line = `${short}: ${t.hops} ${t.hops === 1 ? "hop" : "hops"} from ${from}${via}`;
    out.push({ kind: "traceroute", segment: null, host: h, line, from: t.fromHostId === null ? "" : from });
  }
  return out;
}

/**
 * The lines for a suggestion's hints: by kind, then segment, then host; a kind and segment many hosts share, summarised.
 * Traceroutes are never summarised: each says something of its own. They go by host, then source, Kali first.
 */
function hintLines(hints: Hint[]): string[] {
  const out: string[] = [];
  for (const kind of HINT_ORDER) {
    if (kind === "traceroute") {
      const traces = hints.filter((x) => x.kind === kind)
        .sort((a, b) => shortHostLabel(a.host).localeCompare(shortHostLabel(b.host)) || a.from!.localeCompare(b.from!));
      out.push(...traces.map((x) => x.line));
      continue;
    }
    for (const segment of ["dmz", "internal"] as const) {
      const same = hints.filter((x) => x.kind === kind && x.segment === segment)
        .sort((a, b) => shortHostLabel(a.host).localeCompare(shortHostLabel(b.host)));
      if (same.length >= SUMMARISE_FROM) out.push(SUMMARY[kind](same.length, SEGMENT_SHORT[segment]));
      else out.push(...same.map((x) => x.line));
    }
  }
  return out;
}

/** The longest name a subnet takes (network.rs `MAX_SUBNET_NAME`). */
const MAX_NAME = 40;

/**
 * AD sites and subnets (design spec §5.2, source 4; owner, 2026-12-08): each subnet object in the log whose CIDR is a
 * subnet on the map (the /24 or tunnel subnet the map draws) suggests its description as the subnet's name, and a
 * segment when the description holds the whole word "DMZ" or "internal" (any case). One holding both suggests DMZ, the
 * less trusted segment, so nothing is assumed safer than it is ("Internal DMZ"; owner, 2026-12-11); neither suggests none.
 * The name is suggested only for a subnet with no name and no dismissed name suggestion. The segment is suggested only
 * for a private subnet with no segment of its own or a wider range's, and none from the path or NAT: where those
 * suggest the subnet (`suggested`), AD makes none of its own: its line and name come back in `joins`, for the caller
 * to fold into their suggestion, so one Accept sets both. An object for a subnet that isn't on the map suggests
 * nothing: AD adds no boxes.
 */
function adSuggestions({ onMap, entries, subnets, suggested }: {
  onMap: Set<string>;
  entries: LogEntry[];
  subnets: Subnet[];
  /** The subnets the path or NAT already suggests. */
  suggested: Set<string>;
}): { added: SegmentSuggestion[]; joins: Map<string, { line: string; name?: string }> } {
  const out: SegmentSuggestion[] = [];
  const joins = new Map<string, { line: string; name?: string }>();
  const ad = [...loggedAdSubnets(entries).values()].filter((s) => onMap.has(s.cidr)).sort((a, b) => byAddress(a.cidr, b.cidr));
  for (const { cidr, description } of ad) {
    if (!description) continue;
    const row = subnets.find((s) => s.cidr === cidr);
    const name = row?.name || row?.nameDismissedAt ? undefined : [...description].slice(0, MAX_NAME).join("").trim();
    const dmz = /\bdmz\b/i.test(description);
    const internal = /\binternal\b/i.test(description);
    const word = dmz ? "dmz" : internal ? "internal" : null;
    const settled = isPublic(cidr) || !!row?.segment || storedSegment(cidr, subnets) !== null;
    const line = `AD subnet ${cidr}, description "${description}"`;
    if (suggested.has(cidr)) {
      joins.set(cidr, { line, ...(name ? { name } : {}) });
      continue;
    }
    const segment = settled ? null : word;
    if (!name && !segment) continue;
    out.push({ cidr, hostId: null, segment, ...(name ? { name } : {}), source: "ad", reason: "from AD sites", evidence: [line] });
  }
  return { added: out, joins };
}

/**
 * NAT (design spec §5.2, source 3; owner, 2026-12-08): a host whose IP is public, with no segment of its own and no
 * dismissed suggestion, and exactly one private interface in its logged output once the ones in subnets it is a pivot
 * into (a tunnel through it, or a hop from it) are left out. That interface's subnet is suggested DMZ, and Accept
 * moves the host to the private address with the public one as its published address. Virtual adapters never count.
 * Nothing is suggested for a host whose private address is another host's, or another candidate's too (two hosts behind
 * separate NATs can both be 10.0.0.4; Accept could move only one), when the subnet already
 * has a segment (the scope's, or one set or dismissed by hand), or when the path suggests the subnet: there NAT's lines
 * join the path's evidence instead. Where the path suggests the host DMZ on its own (a pivot), NAT's suggestion takes
 * the path's lines and replaces it, so the host lands in its private subnet as the "Network by segment" artboard draws
 * web-ext01. Hosts behind one subnet share one suggestion.
 */
function natSuggestions({ hosts, valid, tsubs, entries, subnets, stronger }: {
  hosts: Host[];
  valid: Hop[];
  tsubs: TunnelSubnet[];
  entries: LogEntry[];
  subnets: Subnet[];
  stronger: SegmentSuggestion[];
}): SegmentSuggestion[] {
  const byId = new Map(hosts.map((h) => [h.id, h]));
  const bySubnet = new Map<string, { host: Host; ip: string; lines: string[]; replaced: boolean }[]>();
  const candidates: { host: Host; nic: NetInterface }[] = [];
  for (const h of hosts) {
    if (!h.ip || !isPublic(h.ip) || h.segment || h.segmentDismissedAt) continue;
    const pivotInto = (ip: string, prefix: number) => {
      const own = networkOf(ip, prefix);
      return tsubs.some((s) => s.tunnel.viaHostId === h.id && ipInScope(ip, [s.cidr])) ||
        valid.some((x) => x.fromHostId === h.id && ipInScope(byId.get(x.toHostId)!.ip ?? "", [own]));
    };
    const left = loggedInterfaces(entries, h).filter((n) => !n.virtual && !isPublic(n.ip) && !pivotInto(n.ip, n.prefix));
    if (left.length !== 1) continue;
    if (hosts.some((o) => o.id !== h.id && o.ip === left[0].ip)) continue;
    candidates.push({ host: h, nic: left[0] });
  }
  for (const { host: h, nic } of candidates) {
    if (candidates.some((c) => c.host.id !== h.id && c.nic.ip === nic.ip)) continue;
    const cidr = zoneOf(nic.ip, tsubs);
    if (subnets.some((s) => s.cidr === cidr && s.segment) || storedSegment(cidr, subnets) !== null) continue;
    const name = shortHostLabel(h);
    const lines = [`${name} reached on ${h.ip}`, `${name} logged ${nic.name} ${nic.ip}/${nic.prefix}`];
    const path = stronger.find((s) => s.hostId === null && s.cidr === cidr);
    if (path) {
      path.evidence.push(...lines);
      continue;
    }
    const pivot = stronger.find((s) => s.hostId === h.id)?.evidence;
    const move = { host: h, ip: nic.ip, lines: [...lines, ...(pivot ?? []).map((l) => `${name}: ${l}`)], replaced: !!pivot };
    bySubnet.set(cidr, [...(bySubnet.get(cidr) ?? []), move]);
  }
  return [...bySubnet].sort(([a], [b]) => byAddress(a, b)).map(([cidr, moves]) => {
    const published = moves.map((m) => m.host.ip!);
    const replaces = moves.filter((m) => m.replaced).map((m) => m.host.id);
    return {
      cidr, hostId: null, segment: "dmz", source: "nat",
      reason: published.length <= 2 ? `published as ${list(published)}` : `${published.length} hosts published`,
      evidence: moves.flatMap((m) => m.lines),
      readdress: moves.map((m) => ({ hostId: m.host.id, ip: m.ip, publishedIp: m.host.ip! })),
      ...(replaces.length > 0 ? { replaces } : {}),
    };
  });
}
