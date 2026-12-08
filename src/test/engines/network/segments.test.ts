import { describe, expect, it } from "vitest";
import { inheritedSegment, isPublic, scopeSegments, storedSegment } from "../../../engines/network/segments";
import type { Subnet } from "../../../types/network";

describe("isPublic (design spec §5.2: Public is automatic outside the private and special ranges)", () => {
  it.each([
    ["10.0.0.0/8 (RFC 1918)", "10.20.30.40"],
    ["172.16.0.0/12 (RFC 1918), low end", "172.16.0.1"],
    ["172.16.0.0/12 (RFC 1918), high end", "172.31.255.254"],
    ["192.168.0.0/16 (RFC 1918)", "192.168.45.181"],
    ["100.64.0.0/10 (shared address space)", "100.127.0.9"],
    ["169.254.0.0/16 (link-local)", "169.254.10.1"],
    ["127.0.0.0/8 (loopback)", "127.0.0.1"],
    ["fc00::/7 (unique local)", "fd12:3456::1"],
    ["fc00::/7, its other half", "fc00::5"],
    ["fe80::/10 (link-local)", "fe80::1%en0"],
    ["fe80::/10, its last block", "febf::1"],
    ["IPv6 loopback", "::1"],
    ["IPv4-mapped private", "::ffff:10.1.2.3"],
  ])("%s is not Public", (_range, ip) => {
    expect(isPublic(ip)).toBe(false);
  });

  it.each([
    ["just outside 172.16/12", "172.32.0.1"],
    ["just below 172.16/12", "172.15.255.255"],
    ["just outside 100.64/10", "100.128.0.1"],
    ["a documentation address", "203.0.113.2"],
    ["another", "198.51.100.23"],
    ["global IPv6", "2001:db8::10"],
    ["fec0::/10 sits past fe80::/10", "fec0::1"],
    ["IPv4-mapped public", "::ffff:203.0.113.9"],
  ])("%s is Public", (_why, ip) => {
    expect(isPublic(ip)).toBe(true);
  });

  it("a subnet is Public only when it overlaps no private range", () => {
    expect(isPublic("203.0.113.0/28")).toBe(true);
    expect(isPublic("10.0.10.0/24")).toBe(false);
    expect(isPublic("172.0.0.0/8")).toBe(false);
    expect(isPublic("0.0.0.0/0")).toBe(false);
    expect(isPublic("172.32.0.0/16")).toBe(true);
  });

  it("what doesn't parse is not Public", () => {
    expect(isPublic("")).toBe(false);
    expect(isPublic("not an address")).toBe(false);
    expect(isPublic("203.0.113.0/33")).toBe(false);
  });
});

describe("scopeSegments (the scope's labels; owner, 2026-12-04)", () => {
  it("reads a label after a range as a comment: external and public are Public, then dmz and internal", () => {
    expect(scopeSegments("203.0.113.0/24 # external\n198.51.100.0/24 #public\n172.20.10.0/24 # DMZ\n10.0.10.0/24   #  internal servers")).toEqual([
      { cidr: "203.0.113.0/24", segment: "public" },
      { cidr: "198.51.100.0/24", segment: "public" },
      { cidr: "172.20.10.0/24", segment: "dmz" },
      { cidr: "10.0.10.0/24", segment: "internal" },
    ]);
  });

  it("names the map's subnet: the /24 holding a narrower range or one address, a wider range itself", () => {
    expect(scopeSegments("203.0.113.16/28 # external\n10.0.40.5 # internal\n10.1.0.0/16 # internal")).toEqual([
      { cidr: "203.0.113.0/24", segment: "public" },
      { cidr: "10.0.40.0/24", segment: "internal" },
      { cidr: "10.1.0.0/16", segment: "internal" },
    ]);
  });

  it("sets nothing for a range with no label, an unknown label or no valid range", () => {
    expect(scopeSegments("10.0.0.0/24\n10.0.1.0/24 # guest wifi\nnot-a-range # internal\n# internal\n10.0.2.0/24 #")).toEqual([]);
  });
});

describe("storedSegment", () => {
  const row = (cidr: string, segment: Subnet["segment"], name: string | null = null): Subnet => ({ engagementId: "e", cidr, segment, name, nameDismissedAt: null, updatedAt: 0 });

  it("is the subnet's own, else the narrowest wider range's", () => {
    const rows = [row("10.0.0.0/8", "internal"), row("10.1.0.0/16", "dmz"), row("10.1.2.0/24", null, "Servers"), row("10.1.3.0/24", "public")];
    expect(storedSegment("10.1.3.0/24", rows)).toBe("public");
    expect(storedSegment("10.1.2.0/24", rows)).toBe("dmz");
    expect(storedSegment("10.2.0.0/24", rows)).toBe("internal");
    expect(storedSegment("192.168.1.0/24", rows)).toBeNull();
  });

  it("a row set to none gives none, clearing a wider range's; inheritedSegment ignores the subnet's own row", () => {
    const rows = [row("10.0.0.0/8", "internal"), row("10.1.0.0/16", "none"), row("10.2.3.0/24", "none"), row("10.2.4.0/24", "dmz")];
    expect(storedSegment("10.2.3.0/24", rows)).toBeNull();
    expect(storedSegment("10.1.5.0/24", rows)).toBeNull();
    expect(storedSegment("10.2.5.0/24", rows)).toBe("internal");
    expect(inheritedSegment("10.2.3.0/24", rows)).toBe("internal");
    expect(inheritedSegment("10.2.4.0/24", rows)).toBe("internal");
    expect(inheritedSegment("10.1.5.0/24", rows)).toBeNull();
  });
});
