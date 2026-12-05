import type { Segment, Subnet, SubnetSegment } from "../../types/network";
import { networkOf, parseCidr } from "../parse/scope";

/*
 * Network segments (design spec §5.2): Public, DMZ and Internal, in trust order. A subnet outside the private and
 * special ranges is Public with no question asked; DMZ and Internal are only ever set (by hand, or from the scope).
 */

/** What the map calls each segment's box. */
export const SEGMENT_NAME: Record<Segment, string> = { public: "Public network", dmz: "DMZ", internal: "Internal network" };
/** What the legend and the subnet menu call each segment. */
export const SEGMENT_SHORT: Record<Segment, string> = { public: "Public", dmz: "DMZ", internal: "Internal" };

/** The IPv4 ranges that are never Public: RFC 1918, shared address space (100.64/10), link-local and loopback. */
const PRIVATE_V4 = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "127.0.0.0/8"].map(
  (c) => parseCidr(c)!,
);

/** An IPv6 address's first 16 bits, or null when it is not one (a loose check: hex groups and at most one `::`). */
function v6Head(ip: string): number | null {
  const bare = ip.split("%")[0];
  if (!bare.includes(":") || !/^[0-9a-f:.]+$/i.test(bare) || bare.split("::").length > 2) return null;
  if (bare.startsWith("::")) return 0;
  const head = Number.parseInt(bare.split(":")[0], 16);
  return Number.isNaN(head) || head > 0xffff ? null : head;
}

/**
 * Whether an address or subnet is Public: outside every private and special range (RFC 1918 10/8, 172.16/12,
 * 192.168/16; 100.64/10; 169.254/16; loopback; IPv6 fc00::/7 and fe80::/10). A subnet that overlaps one of them is
 * not Public. Anything that doesn't parse is not Public.
 */
export function isPublic(addressOrCidr: string): boolean {
  const entry = addressOrCidr.trim();
  const v4 = parseCidr(entry);
  if (v4) return PRIVATE_V4.every((p) => ((v4.base & p.mask) >>> 0) !== p.base && ((p.base & v4.mask) >>> 0) !== v4.base);
  const [addr, bits] = entry.split("/");
  if (bits !== undefined && !/^\d{1,3}$/.test(bits)) return false;
  const head = v6Head(addr);
  if (head === null) return false;
  // Loopback (and the unspecified address); an IPv4-mapped address goes by its IPv4 half.
  if (/^::1?$/.test(addr)) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (mapped) return isPublic(mapped[1]);
  // fc00::/7 (unique local) and fe80::/10 (link-local).
  return (head & 0xfe00) !== 0xfc00 && (head & 0xffc0) !== 0xfe80;
}

/** A scope label's word, as the owner chose it (2026-12-04): external and public are both Public. */
const SCOPE_LABEL: Record<string, Segment> = { external: "public", public: "public", dmz: "dmz", internal: "internal" };

/**
 * The segments a scope sets up front (design spec §5.2, Segment suggestions, source 1): a label after a range, as a
 * comment on its line (`203.0.113.0/28 # external`, `10.0.10.0/24 # internal`). Each labelled range names the map's
 * subnet: a /24 or narrower range (or one address) the /24 that holds it, as the map draws it; a wider range itself,
 * which then covers every subnet inside it. Lines with no label, an unknown one or no valid range set nothing.
 */
export function scopeSegments(text: string): { cidr: string; segment: Segment }[] {
  const out = new Map<string, Segment>();
  for (const line of text.split(/\r?\n/)) {
    const hash = line.indexOf("#");
    if (hash < 0) continue;
    const segment = SCOPE_LABEL[line.slice(hash + 1).trim().split(/\s+/)[0]?.toLowerCase() ?? ""];
    const range = line.slice(0, hash).trim();
    const c = parseCidr(range);
    if (!segment || !c) continue;
    const prefix = range.includes("/") ? Number(range.split("/")[1]) : 32;
    const base = `${c.base >>> 24}.${(c.base >>> 16) & 255}.${(c.base >>> 8) & 255}.${c.base & 255}`;
    out.set(networkOf(base, Math.min(prefix, 24)), segment);
  }
  return [...out].map(([cidr, segment]) => ({ cidr, segment }));
}

/**
 * A subnet's segment as set: its own row's, else the narrowest wider range's (a scope label on a /16 covers its /24s),
 * else null. A row set to `none` gives none, clearing what a wider range would. The automatic Public rule is the
 * caller's.
 */
export function storedSegment(cidr: string, subnets: Subnet[]): Segment | null {
  const own = subnets.find((s) => s.cidr === cidr)?.segment;
  if (own) return own === "none" ? null : own;
  return inheritedSegment(cidr, subnets);
}

/** The segment a subnet gets from the narrowest wider range that has one set (`none` there gives none), else null. */
export function inheritedSegment(cidr: string, subnets: Subnet[]): Segment | null {
  const c = parseCidr(cidr);
  if (!c) return null;
  let best: { segment: SubnetSegment; mask: number } | undefined;
  for (const s of subnets) {
    const w = s.segment ? parseCidr(s.cidr) : null;
    if (!w || w.mask >= c.mask || ((c.base & w.mask) >>> 0) !== w.base) continue;
    if (!best || w.mask > best.mask) best = { segment: s.segment!, mask: w.mask };
  }
  return !best || best.segment === "none" ? null : best.segment;
}
