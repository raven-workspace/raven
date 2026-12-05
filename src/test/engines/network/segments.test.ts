import { describe, expect, it } from "vitest";
import { isPublic } from "../../../engines/network/segments";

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
