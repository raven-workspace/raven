import { describe, expect, it } from "vitest";
import { loggedAdSubnets, parseAdSubnets } from "../../../engines/parse/adSubnets";
import type { LogEntry } from "../../../types/log";

/*
 * AD subnet objects in logged output (design spec §5.2, Segment suggestions, source 4). Synthetic output only: the
 * domain is example.test, the subnets lab-style private ranges.
 */

const SITES = "CN=Subnets,CN=Sites,CN=Configuration,DC=example,DC=test";
const ldif = (cidr: string, ...lines: string[]) => [`dn: CN=${cidr},${SITES}`, "objectClass: subnet", `cn: ${cidr}`, ...lines].join("\n");

describe("parseAdSubnets: ldapsearch LDIF", () => {
  it("reads each subnet object's CIDR and description", () => {
    const out = [ldif("10.0.10.0/24", "description: Servers"), ldif("10.0.20.0/24", "description: Workstations")].join("\n\n");
    expect(parseAdSubnets(out)).toEqual([
      { cidr: "10.0.10.0/24", description: "Servers" },
      { cidr: "10.0.20.0/24", description: "Workstations" },
    ]);
  });

  it("unfolds a folded line by exactly one space, keeping a space the fold lands on", () => {
    // Folded after "Branch": the continuation is the fold's one space, then the value's own.
    expect(parseAdSubnets(ldif("10.0.30.0/24", "description: Branch", "  office"))).toEqual([{ cidr: "10.0.30.0/24", description: "Branch office" }]);
    expect(parseAdSubnets(ldif("10.0.30.0/24", "description: Bran", " ch office"))).toEqual([{ cidr: "10.0.30.0/24", description: "Branch office" }]);
  });

  it("unfolds a folded dn, so the CIDR comes from it when there is no cn", () => {
    const out = ["dn: CN=10.0.40.0/24,CN=Subnets,CN=Sites,CN=Configur", " ation,DC=example,DC=test", "description: Lab"].join("\n");
    expect(parseAdSubnets(out)).toEqual([{ cidr: "10.0.40.0/24", description: "Lab" }]);
  });

  it("decodes a base64 value, folded or not, as UTF-8", () => {
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode("Büro internal")));
    expect(parseAdSubnets(ldif("10.0.10.0/24", `description:: ${b64}`))[0].description).toBe("Büro internal");
    expect(parseAdSubnets(ldif("10.0.10.0/24", `description:: ${b64.slice(0, 6)}`, ` ${b64.slice(6)}`))[0].description).toBe("Büro internal");
  });

  it("base64 that won't decode gives no description, and the object is still read", () => {
    expect(parseAdSubnets(ldif("10.0.10.0/24", "description:: %%%not base64%%%"))).toEqual([{ cidr: "10.0.10.0/24", description: null }]);
  });

  it("reads CRLF output", () => {
    const out = [ldif("10.0.10.0/24", "description: Branch", "  office"), ldif("10.0.20.0/24", "description: Workstations")].join("\n\n");
    expect(parseAdSubnets(out.replace(/\n/g, "\r\n"))).toEqual([
      { cidr: "10.0.10.0/24", description: "Branch office" },
      { cidr: "10.0.20.0/24", description: "Workstations" },
    ]);
  });

  it("skips comments, objects outside the Subnets container and IPv6 subnets", () => {
    const out = [
      "# 10.0.10.0/24, Subnets, Sites, Configuration, example.test",
      ldif("10.0.10.0/24", "description: Servers"),
      "",
      "dn: CN=WS-0142,CN=Computers,DC=example,DC=test\nobjectClass: computer\ncn: WS-0142\ndescription: internal",
      "",
      ldif("fd00:10::/64", "description: v6"),
    ].join("\n");
    expect(parseAdSubnets(out)).toEqual([{ cidr: "10.0.10.0/24", description: "Servers" }]);
  });

  it("names a subnet at its network address", () => {
    expect(parseAdSubnets(ldif("10.0.10.7/24"))).toEqual([{ cidr: "10.0.10.0/24", description: null }]);
  });
});

describe("parseAdSubnets: PowerShell's list view", () => {
  it("reads Get-DomainSubnet and Get-ADReplicationSubnet records, joining a wrapped value", () => {
    const out = [
      "name              : 10.0.10.0/24",
      // Wrapped at the console's width, mid-word, onto a line indented to the value's column.
      "description       : Servers in the datac",
      "                    entre",
      `distinguishedname : CN=10.0.10.0/24,${SITES}`,
      "objectclass       : {top, subnet}",
      "",
      "Description       : Workstations",
      `DistinguishedName : CN=10.0.20.0/24,${SITES}`,
      "Location          :",
      "Name              : 10.0.20.0/24",
      "ObjectClass       : subnet",
    ].join("\r\n");
    expect(parseAdSubnets(out)).toEqual([
      { cidr: "10.0.10.0/24", description: "Servers in the datacentre" },
      { cidr: "10.0.20.0/24", description: "Workstations" },
    ]);
  });
});

describe("loggedAdSubnets", () => {
  const entry = (output: string, at: number): LogEntry => ({
    id: `l${at}`, engagementId: "e1", kind: "command", title: "ldapsearch", titleEdited: false, ranOn: "dc01", hostIds: [], observations: null,
    returnedNothing: false, private: false, content: { kind: "command", blocks: [{ command: "ldapsearch", output }] }, at, createdAt: at, updatedAt: at,
  });

  it("keeps the newest entry's object for each CIDR", () => {
    const out = loggedAdSubnets([entry(ldif("10.0.10.0/24", "description: Old"), 1), entry(ldif("10.0.10.0/24", "description: New"), 2)]);
    expect([...out.values()]).toEqual([{ cidr: "10.0.10.0/24", description: "New" }]);
  });
});
