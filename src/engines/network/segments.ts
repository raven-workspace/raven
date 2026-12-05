import type { Segment } from "../../types/network";
import { parseCidr } from "../parse/scope";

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
