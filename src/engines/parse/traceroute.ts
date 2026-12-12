import type { Host } from "../../types/host";
import type { CommandBlock, LogEntry } from "../../types/log";
import { hostsNamedIn, isKaliLabel } from "../attribution";

/*
 * Traceroutes in logged output, for the segment suggestions' traceroute hint (design spec §5.2; RAV-359). Two shapes
 * are read, each a header line and then one line per hop:
 * - Linux `traceroute`: `traceroute to dc01 (10.0.10.5), 30 hops max, 60 byte packets`, then
 *   ` 1  gateway (10.10.14.1)  0.512 ms …`, ` 1  10.10.14.1  0.512 ms …` with `-n`, or ` 2  * * *`;
 * - Windows `tracert`: `Tracing route to dc01 [10.0.10.5]` (or `Tracing route to 10.0.10.5 over a maximum of 30 hops`),
 *   then `  1    <1 ms    <1 ms    <1 ms  10.10.14.1`, `  3    20 ms  …  dc01 [10.0.10.5]` or
 *   `  2     *        *        *     Request timed out.`.
 * Lines it can't read are skipped. The output is untrusted: it is only read as text, never run or rendered as HTML.
 */

export interface TraceHop {
  /** The hop's number: the TTL its reply came back at. */
  ttl: number;
  /** The first address that answered at this TTL; null when none did (`* * *`). */
  ip: string | null;
}

export interface Traceroute {
  /** The address traced to, as the header names it. */
  target: string;
  /** The hops in the order printed, each TTL once. */
  hops: TraceHop[];
}

const IP = String.raw`(\d{1,3}(?:\.\d{1,3}){3})`;
/** `traceroute to <name> (<ip>), …` or `traceroute to <ip> (<ip>), …`. */
const LINUX_HEADER = new RegExp(String.raw`^\s*traceroute to \S+ \(${IP}\)`, "i");
/** `Tracing route to <name> [<ip>]` or `Tracing route to <ip> over …`. */
const WINDOWS_HEADER = new RegExp(String.raw`^\s*Tracing route to (?:\S+ \[${IP}\]|${IP}(?:\s|$))`, "i");
const HOP_LINE = /^\s*(\d{1,3})\s+(.*)$/;
/** An address in a hop line: bare (`-n`, tracert), in brackets after a name (tracert) or in parentheses (traceroute). */
const HOP_IP = new RegExp(String.raw`(?:^|[\s(\[])${IP}(?=[\s)\]]|$)`);

function validIp(ip: string): boolean {
  return ip.split(".").every((o) => Number(o) <= 255);
}

/** Each traceroute in the output, in order: a header, then its hops until the next header. */
export function parseTraceroutes(output: string): Traceroute[] {
  const out: Traceroute[] = [];
  let cur: Traceroute | null = null;
  for (const line of output.split(/\r?\n/)) {
    const header = LINUX_HEADER.exec(line) ?? WINDOWS_HEADER.exec(line);
    if (header) {
      const target = header[1] ?? header[2];
      cur = validIp(target) ? { target, hops: [] } : null;
      if (cur) out.push(cur);
      continue;
    }
    if (!cur) continue;
    const hop = HOP_LINE.exec(line);
    if (!hop) continue;
    const ttl = Number(hop[1]);
    const last = cur.hops[cur.hops.length - 1];
    // A hop number that doesn't climb is no hop line (a stray count, a wrapped line).
    if (ttl < 1 || (last && ttl <= last.ttl)) continue;
    const ip = HOP_IP.exec(hop[2])?.[1] ?? null;
    cur.hops.push({ ttl, ip: ip && validIp(ip) ? ip : null });
  }
  return out;
}

/**
 * How far a traceroute's target is: the TTL its reply came back at, and the first hop's address (null when the first
 * hop didn't answer, or is the target itself). Null when the target never answered: a trace cut short says nothing.
 */
export function traceReach(trace: Traceroute): { hops: number; firstHop: string | null } | null {
  const reached = trace.hops.find((h) => h.ip === trace.target);
  if (!reached) return null;
  const first = trace.hops.find((h) => h.ttl === 1)?.ip ?? null;
  return { hops: reached.ttl, firstHop: first === trace.target ? null : first };
}

/** A traceroute that reached a known host from a known source. */
export interface LoggedTraceroute {
  /** The host traced to: the one whose IP or published IP is the target. */
  hostId: string;
  /** The host it ran on; null for Kali. */
  fromHostId: string | null;
  hops: number;
  firstHop: string | null;
  at: number;
}

/**
 * The machine one block ran on: its shell label first, then the entry's Ran on (RAV-180), the way `shellHost` reads
 * them. `kali` for the attacker box, a host for a pivot, and null when neither names exactly one of the two.
 */
function ranOnOf(block: CommandBlock, entry: LogEntry, hosts: Host[]): "kali" | Host | null {
  for (const label of [block.shell ?? "", entry.ranOn ?? ""]) {
    const text = label.trim();
    if (!text) continue;
    if (isKaliLabel(text)) return "kali";
    const found = hostsNamedIn(text, hosts, "");
    if (found.length === 0) continue;
    return found.length === 1 ? hosts.find((h) => h.id === found[0].id)! : null;
  }
  return null;
}

/**
 * Every logged traceroute whose source is known (Kali or a host) and whose target is a known host, the latest from each
 * source to each host: by the entry's time, then the later block and trace within it. A trace from a host to itself, or
 * one whose target never answered, counts for nothing.
 */
export function loggedTraceroutes(entries: LogEntry[], hosts: Host[]): LoggedTraceroute[] {
  const latest = new Map<string, LoggedTraceroute>();
  const oldestFirst = entries.filter((e) => e.content.kind === "command").sort((a, b) => a.at - b.at);
  for (const entry of oldestFirst) {
    if (entry.content.kind !== "command") continue;
    for (const block of entry.content.blocks) {
      const traces = parseTraceroutes(block.output);
      if (traces.length === 0) continue;
      const source = ranOnOf(block, entry, hosts);
      if (source === null) continue;
      const fromHostId = source === "kali" ? null : source.id;
      for (const trace of traces) {
        const reach = traceReach(trace);
        const target = hosts.find((h) => h.ip === trace.target) ?? hosts.find((h) => h.publishedIp === trace.target);
        if (!reach || !target || target.id === fromHostId) continue;
        latest.set(`${target.id}\n${fromHostId ?? ""}`, { hostId: target.id, fromHostId, ...reach, at: entry.at });
      }
    }
  }
  return [...latest.values()];
}
