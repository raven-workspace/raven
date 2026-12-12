import { describe, expect, it } from "vitest";
import { loggedTraceroutes, parseTraceroutes, traceReach } from "../../../engines/parse/traceroute";
import type { Host } from "../../../types/host";
import type { CommandBlock, LogEntry } from "../../../types/log";

/*
 * Traceroute and tracert output (RAV-359). Synthetic data only: 10.10.14.x is a lab VPN range, 172.16.x and 10.0.x
 * lab-style private ones, 203.0.113.x a documentation range.
 */

const LINUX = `traceroute to dc01.example.test (10.0.10.5), 30 hops max, 60 byte packets
 1  10.10.14.1 (10.10.14.1)  20.134 ms  20.101 ms  20.087 ms
 2  * * *
 3  dc01.example.test (10.0.10.5)  41.502 ms  41.488 ms  41.470 ms`;

const LINUX_N = `traceroute to 10.0.10.5 (10.0.10.5), 30 hops max, 60 byte packets
 1  10.10.14.1  20.134 ms  20.101 ms  20.087 ms
 2  10.0.0.1  30.002 ms 10.0.0.2  30.410 ms  30.398 ms
 3  10.0.10.5  41.502 ms  41.488 ms  41.470 ms`;

const TRACERT = `
Tracing route to dc01.example.test [10.0.10.5]
over a maximum of 30 hops:

  1    <1 ms    <1 ms    <1 ms  172.16.5.1
  2     *        *        *     Request timed out.
  3     1 ms     1 ms     1 ms  dc01.example.test [10.0.10.5]

Trace complete.`;

const TRACERT_D = `
Tracing route to 10.0.10.5 over a maximum of 30 hops

  1    <1 ms    <1 ms    <1 ms  10.0.10.5

Trace complete.`;

describe("parseTraceroutes", () => {
  it("reads Linux traceroute: the target, and each hop's first address, null where none answered", () => {
    expect(parseTraceroutes(LINUX)).toEqual([
      { form: "traceroute", target: "10.0.10.5", hops: [{ ttl: 1, ip: "10.10.14.1" }, { ttl: 2, ip: null }, { ttl: 3, ip: "10.0.10.5" }] },
    ]);
    expect(parseTraceroutes(LINUX_N)[0].hops).toEqual([{ ttl: 1, ip: "10.10.14.1" }, { ttl: 2, ip: "10.0.0.1" }, { ttl: 3, ip: "10.0.10.5" }]);
  });

  it("reads Windows tracert, with and without names", () => {
    expect(parseTraceroutes(TRACERT)).toEqual([
      { form: "tracert", target: "10.0.10.5", hops: [{ ttl: 1, ip: "172.16.5.1" }, { ttl: 2, ip: null }, { ttl: 3, ip: "10.0.10.5" }] },
    ]);
    expect(parseTraceroutes(TRACERT_D)).toEqual([{ form: "tracert", target: "10.0.10.5", hops: [{ ttl: 1, ip: "10.0.10.5" }] }]);
  });

  it("reads each of several traces in one output", () => {
    expect(parseTraceroutes(`${LINUX}\n${TRACERT}`).map((t) => t.hops.length)).toEqual([3, 3]);
  });

  it("skips lines it can't read, a hop number that doesn't climb, and output before any header", () => {
    const out = `   1  10.9.9.9  1 ms
traceroute to 10.0.10.5 (10.0.10.5), 30 hops max, 60 byte packets
 1  10.10.14.1  1 ms
garbage <script>alert(1)</script>
 1  10.10.14.9  1 ms
 2  999.1.1.1  1 ms
 3  10.0.10.5  1 ms`;
    expect(parseTraceroutes(out)).toEqual([
      { form: "traceroute", target: "10.0.10.5", hops: [{ ttl: 1, ip: "10.10.14.1" }, { ttl: 2, ip: null }, { ttl: 3, ip: "10.0.10.5" }] },
    ]);
  });

  it("reads nothing from output with no traceroute in it, or a header with no valid address", () => {
    expect(parseTraceroutes("")).toEqual([]);
    expect(parseTraceroutes("PING 10.0.10.5 (10.0.10.5) 56(84) bytes of data.\n1 packets transmitted")).toEqual([]);
    expect(parseTraceroutes("traceroute to x (300.1.1.1), 30 hops max\n 1  10.10.14.1  1 ms")).toEqual([]);
    expect(parseTraceroutes("traceroute: unknown host dc02")).toEqual([]);
  });
});

describe("traceReach", () => {
  it("gives the TTL the target answered at and the first hop", () => {
    expect(traceReach(parseTraceroutes(LINUX)[0])).toEqual({ hops: 3, firstHop: "10.10.14.1" });
  });

  it("names no first hop when the target is the first hop, or the first hop didn't answer", () => {
    expect(traceReach(parseTraceroutes(TRACERT_D)[0])).toEqual({ hops: 1, firstHop: null });
    const silent = "traceroute to 10.0.10.5 (10.0.10.5), 30 hops max\n 1  * * *\n 2  10.0.10.5  1 ms";
    expect(traceReach(parseTraceroutes(silent)[0])).toEqual({ hops: 2, firstHop: null });
  });

  it("is null for a trace the target never answered: cut short, or run out of hops", () => {
    const cut = LINUX.split("\n").slice(0, 3).join("\n");
    expect(traceReach(parseTraceroutes(cut)[0])).toBeNull();
    const lost = "traceroute to 10.0.10.5 (10.0.10.5), 3 hops max\n 1  10.10.14.1  1 ms\n 2  * * *\n 3  * * *";
    expect(traceReach(parseTraceroutes(lost)[0])).toBeNull();
  });
});

describe("loggedTraceroutes", () => {
  const host = (id: string, ip: string | null, p: Partial<Host> = {}): Host => ({
    id, engagementId: "e1", name: id, ip, os: "linux", boardColumn: "information-gathering", boardManual: false,
    access: "none", createdAt: 0, updatedAt: 0, dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, ...p,
  });
  const HOSTS = [host("dc01", "10.0.10.5"), host("web02", "172.16.5.10"), host("mx01", "172.16.5.25", { publishedIp: "203.0.113.25" })];
  const entry = (ranOn: string | null, output: string, at = 1, block: Partial<CommandBlock> = {}): LogEntry => ({
    id: `l-${at}`, engagementId: "e1", kind: "command", title: "traceroute", titleEdited: false, ranOn, hostIds: [],
    observations: null, returnedNothing: false, private: false,
    content: { kind: "command", blocks: [{ command: "traceroute 10.0.10.5", output, ...block }] }, at, createdAt: at, updatedAt: at,
  });

  it("a trace from Kali to a known host counts, with no pivot", () => {
    expect(loggedTraceroutes([entry("kali-vm", LINUX)], HOSTS)).toEqual([
      { hostId: "dc01", fromHostId: null, hops: 3, firstHop: "10.10.14.1", at: 1 },
    ]);
  });

  it("a trace from a pivot names it, by Ran on or by the block's shell", () => {
    expect(loggedTraceroutes([entry("web02", TRACERT)], HOSTS)).toEqual([
      { hostId: "dc01", fromHostId: "web02", hops: 3, firstHop: "172.16.5.1", at: 1 },
    ]);
    // The shell label goes first, as `shellHost` reads it: a prompt on web02 beats a Kali Ran on.
    expect(loggedTraceroutes([entry("kali-vm", TRACERT, 1, { shell: "www-data@web02" })], HOSTS)[0].fromHostId).toBe("web02");
    expect(loggedTraceroutes([entry("web02", LINUX, 1, { shell: "kali" })], HOSTS)[0].fromHostId).toBeNull();
  });

  it("a tracert never ran on Kali: under a Kali Ran on and no host-naming shell label, its source is unknown", () => {
    expect(loggedTraceroutes([entry("kali-vm", TRACERT)], HOSTS)).toEqual([]);
    expect(loggedTraceroutes([entry("kali-vm", TRACERT, 1, { shell: "Evil-WinRM" })], HOSTS)).toEqual([]);
    expect(loggedTraceroutes([entry("web02", TRACERT, 1, { shell: "kali" })], HOSTS)).toEqual([]);
    // It doesn't hide an earlier trace from Kali either.
    expect(loggedTraceroutes([entry("kali", LINUX, 1), entry("kali", TRACERT, 2)], HOSTS)).toEqual([
      { hostId: "dc01", fromHostId: null, hops: 3, firstHop: "10.10.14.1", at: 1 },
    ]);
  });

  it("reads a shell label naming a host by its name in the engagement's domain", () => {
    const block = { shell: "www-data@web02.example.test" };
    expect(loggedTraceroutes([entry("kali", TRACERT, 1, block)], HOSTS, "example.test")[0].fromHostId).toBe("web02");
  });

  it("a trace whose source is unknown or ambiguous counts for nothing", () => {
    expect(loggedTraceroutes([entry(null, LINUX)], HOSTS)).toEqual([]);
    expect(loggedTraceroutes([entry("parrot", LINUX)], HOSTS)).toEqual([]);
    expect(loggedTraceroutes([entry("web02 and mx01", LINUX)], HOSTS)).toEqual([]);
  });

  it("a trace to an address no host has, or from a host to itself, counts for nothing", () => {
    const other = LINUX.replaceAll("10.0.10.5", "10.0.10.99");
    expect(loggedTraceroutes([entry("kali", other)], HOSTS)).toEqual([]);
    expect(loggedTraceroutes([entry("dc01", LINUX)], HOSTS)).toEqual([]);
  });

  it("a trace to a host's published address counts for that host", () => {
    const pub = "traceroute to 203.0.113.25 (203.0.113.25), 30 hops max\n 1  10.10.14.1  1 ms\n 2  203.0.113.25  2 ms";
    expect(loggedTraceroutes([entry("kali", pub)], HOSTS)).toEqual([{ hostId: "mx01", fromHostId: null, hops: 2, firstHop: "10.10.14.1", at: 1 }]);
  });

  it("keeps the latest trace from each source to each host", () => {
    const later = LINUX_N.replace(" 2  10.0.0.1  30.002 ms 10.0.0.2  30.410 ms  30.398 ms\n 3", " 2");
    const got = loggedTraceroutes([entry("kali", later, 5), entry("kali", LINUX, 2), entry("web02", TRACERT, 1)], HOSTS);
    expect(got).toEqual([
      { hostId: "dc01", fromHostId: "web02", hops: 3, firstHop: "172.16.5.1", at: 1 },
      { hostId: "dc01", fromHostId: null, hops: 2, firstHop: "10.10.14.1", at: 5 },
    ]);
  });

  it("reads only command entries, and adds nothing for truncated or unreadable output", () => {
    const note: LogEntry = { ...entry("kali", ""), kind: "note", content: { kind: "note", text: LINUX } };
    const cut = LINUX.split("\n").slice(0, 2).join("\n");
    expect(loggedTraceroutes([note, entry("kali", cut, 2), entry("kali", "\u0000\u001b[31mnope", 3)], HOSTS)).toEqual([]);
  });
});
