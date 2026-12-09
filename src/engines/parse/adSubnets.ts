import type { LogEntry } from "../../types/log";
import { networkOf, parseCidr } from "./scope";

/*
 * AD subnet objects (`CN=Subnets,CN=Sites,CN=Configuration`) in logged output, for the segment suggestions' fourth
 * source (design spec §5.2). Three shapes are read, each a list of `key: value` records:
 * - ldapsearch LDIF: `dn: CN=10.0.20.0/24,CN=Subnets,…`, then `cn:`, `description:` (or `description::` in base64),
 *   records apart by a blank line, long lines folded onto lines that start with one space;
 * - PowerView's `Get-DomainSubnet`: `name : 10.0.20.0/24`, `description : …`, `distinguishedname : …`;
 * - `Get-ADReplicationSubnet` (with `-Properties Description`): `Name : …`, `Description : …`, `DistinguishedName : …`.
 * The output is untrusted: it is only read as text, never run or rendered as HTML.
 */

export interface AdSubnet {
  /** The subnet as the object names it, at its network address (`10.0.20.0/24`). */
  cidr: string;
  /** The object's description, its whitespace collapsed; null when it has none. */
  description: string | null;
}

/** An object in the Subnets container of the Configuration partition. */
const SUBNETS_DN = /,\s*CN=Subnets\s*,\s*CN=Sites\s*,\s*CN=Configuration\s*,/i;

/** `key: value`, `key:: base64` (LDIF) or `key   : value` (PowerShell's list view). */
const KEY_LINE = /^([A-Za-z][\w-]*)[ \t]*(::?)[ \t]?(.*)$/;

function decodeBase64(value: string): string {
  try {
    const bytes = Uint8Array.from(atob(value.trim()), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

/** Each record's keys (lower case) and their values, in order. */
function records(output: string): Map<string, string[]>[] {
  const out: Map<string, string[]>[] = [];
  let cur: Map<string, string[]> | null = null;
  let last: { key: string; b64: boolean } | null = null;
  const lines = output.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") {
      cur = null;
      last = null;
      continue;
    }
    // A folded LDIF line, or a long PowerShell value wrapped onto the next line under its column.
    if (/^\s/.test(line) && cur && last) {
      const vals = cur.get(last.key)!;
      // An LDIF record (it has a `dn:`) folds after exactly one space, which may be followed by a space of the value's
      // own (RFC 2849); PowerShell's list view indents to the value's column.
      vals[vals.length - 1] += cur.has("dn") ? line.slice(1) : line.trimStart();
      continue;
    }
    if (line.startsWith("#")) continue;
    const m = KEY_LINE.exec(line);
    if (!m) {
      last = null;
      continue;
    }
    const key = m[1].toLowerCase();
    if (key === "dn" && cur && cur.size > 0) cur = null;
    if (!cur) {
      cur = new Map();
      out.push(cur);
    }
    cur.set(key, [...(cur.get(key) ?? []), m[3]]);
    last = { key, b64: m[2] === "::" };
    // A base64 value is decoded once it is whole: after any folded lines.
    if (last.b64) {
      let j = i + 1;
      while (j < lines.length && /^ /.test(lines[j])) cur.get(key)![cur.get(key)!.length - 1] += lines[j++].slice(1);
      const vals = cur.get(key)!;
      vals[vals.length - 1] = decodeBase64(vals[vals.length - 1]);
      i = j - 1;
      last = null;
    }
  }
  return out;
}

/** `10.0.20.0/24` at its network address, or null when it isn't an IPv4 subnet with a prefix. */
function subnetCidr(value: string | undefined): string | null {
  const v = value?.trim() ?? "";
  if (!v.includes("/") || !parseCidr(v)) return null;
  const [ip, bits] = v.split("/");
  return networkOf(ip, Number(bits));
}

/** The AD subnet objects in one command's output, in the order they appear. */
export function parseAdSubnets(output: string): AdSubnet[] {
  const out: AdSubnet[] = [];
  for (const r of records(output)) {
    const dn = r.get("dn")?.[0] ?? r.get("distinguishedname")?.[0] ?? "";
    const classes = r.get("objectclass")?.join(" ") ?? "";
    if (!SUBNETS_DN.test(dn) && !/\bsubnet\b/i.test(classes)) continue;
    const cidr = subnetCidr(r.get("cn")?.[0]) ?? subnetCidr(r.get("name")?.[0]) ?? subnetCidr(/^CN=([^,]+),/i.exec(dn)?.[1]);
    if (!cidr) continue;
    const description = (r.get("description")?.[0] ?? "").replace(/\s+/g, " ").trim();
    out.push({ cidr, description: description || null });
  }
  return out;
}

/** Every AD subnet object the log's command output shows, one per CIDR: the newest entry's. */
export function loggedAdSubnets(entries: LogEntry[]): Map<string, AdSubnet> {
  const out = new Map<string, AdSubnet>();
  const newestFirst = entries.filter((e) => e.content.kind === "command").sort((a, b) => b.at - a.at);
  for (const e of newestFirst) {
    if (e.content.kind !== "command") continue;
    for (const block of e.content.blocks) {
      for (const s of parseAdSubnets(block.output)) if (!out.has(s.cidr)) out.set(s.cidr, s);
    }
  }
  return out;
}
