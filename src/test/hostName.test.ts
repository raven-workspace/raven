import { describe, expect, it } from "vitest";
import { shortHostLabel, shortHostName } from "../lib/hostName";
import type { Host } from "../types/host";

describe("shortHostName", () => {
  it("keeps the first DNS label", () => {
    expect(shortHostName("web-portal-dmz-frontend-01.dmz.acme.corp")).toBe("web-portal-dmz-frontend-01");
  });
  it("leaves IPs and single labels alone", () => {
    expect(shortHostName("10.10.20.15")).toBe("10.10.20.15");
    expect(shortHostName("dc01")).toBe("dc01");
  });
});

describe("shortHostLabel", () => {
  const host = (name: string, ip: string | null) => ({ id: "h1", name, ip }) as Host;
  it("is the short name, else the IP, else the id", () => {
    expect(shortHostLabel(host("web-portal-dmz-frontend-01.dmz.acme.corp", "10.10.20.15"))).toBe("web-portal-dmz-frontend-01");
    expect(shortHostLabel(host("", "10.10.20.15"))).toBe("10.10.20.15");
    expect(shortHostLabel(host("", null))).toBe("h1");
  });
});
