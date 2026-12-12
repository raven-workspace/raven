import type { BoardColumn, HostOs } from '../../types/host';
import type { CommandBlock, LogContent, LogKind } from '../../types/log';
import type { ScanPort } from '../../types/service';
import {
  caughtShellHost,
  HOST_IP,
  hostsNamedIn,
  isKaliLabel,
  namedHostsInLine,
  shellHost,
  withRhost,
  type HostRef,
} from '../attribution';
import type { CaughtShell } from '../../types/terminal';
import { detectOsFromScan } from '../parse/commandOutput';
import { detectAndParseScan, parseMultiHostScan, type ParsedPort } from '../parse/scan';
import { splitPaste } from '../parse/logPaste';
import { ipInScope } from '../parse/scope';
import type { LibraryCommand } from '../library/types';
import { httpParts, httpTitle } from './http';
import { findFlagInPaste } from './flag';
import { expandLineVariables } from './housekeeping';
import { detectKind } from './kind';
import { commandTitle, flagTitle, noteTitle, screenshotFileName } from './titles';

export type { ScanPort };

export type CaptureDraft = {
  kind: LogKind;
  title: string;
  hostIds: string[];
  ranOn: string;
  content: LogContent;
  unknownScopeIps: string[];
  scan: { hostId: string; ports: ScanPort[]; os: HostOs | null } | null;
};

export type DraftInput = {
  text: string;
  image: { mime: string } | null;
  kind?: LogKind;
  hosts: (HostRef & { column: BoardColumn })[];
  scope: string[];
  domain: string;
  machines: string[];
  lastRanOn: string | null;
  /** The command library: it names a command's title and tells a command from a note. */
  library: LibraryCommand[];
  /** A command entry's blocks as already read (a terminal command, from its signed marks), instead of `text` split. */
  blocks?: CommandBlock[];
  /** The host a terminal session is pinned to: a command naming `$RHOST` names it. Never a fallback. */
  sessionHost?: HostRef | null;
  /**
   * Where the caught shell that ran a terminal command was (RAV-165): the fallback for a block whose prompt and command
   * line name no host. Absent for pasted text and Raven's own shell.
   */
  caughtShell?: CaughtShell | null;
  /**
   * The variables the shell that ran a terminal command held from its earlier typed lines (RAV-377): `$IP` after an
   * earlier `export IP=10.10.11.5` names that IP. Absent for pasted text.
   */
  variables?: ReadonlyMap<string, string>;
  /** For a caught shell's command, the variables Raven's own shell held when it ran the outer command line. */
  outerVariables?: ReadonlyMap<string, string>;
};

function union(lists: HostRef[][]): HostRef[] {
  const seen = new Set<string>();
  const out: HostRef[] = [];
  for (const h of lists.flat()) {
    if (seen.has(h.id)) continue;
    seen.add(h.id);
    out.push(h);
  }
  return out;
}

function ipsOf(text: string): string[] {
  return Array.from(new Set(text.match(HOST_IP) ?? []));
}

/** Parser placeholders for "no version seen"; stored as blank so they never overwrite a real guess. */
const VERSION_PLACEHOLDERS = new Set(['unknown version', 'unknown', 'raw port intake']);
/** Port states a capture keeps from a scan. */
export const OPEN_STATES = new Set(['open', 'open|filtered']);

/**
 * Rustscan's bare `Open ip:port` path names no service and fills in `unknown` / `Unknown`. That pair is a
 * placeholder, not nmap's own `unknown`, so it is blanked. (The XML/gnmap `|| 'unknown'` fallbacks can't be
 * told apart from a real nmap `unknown` and are kept.)
 */
const isPlaceholderService = (format: string, p: ParsedPort) =>
  format === 'rustscan' && p.service === 'unknown' && p.version === 'Unknown';

function toScanPorts(ports: ParsedPort[], format: string): ScanPort[] {
  return ports
    .filter((p) => OPEN_STATES.has(p.state.toLowerCase()))
    .map((p) => ({
      port: p.port,
      protocol: p.protocol === 'udp' ? 'udp' : 'tcp',
      state: p.state,
      service: isPlaceholderService(format, p) ? '' : p.service,
      version: VERSION_PLACEHOLDERS.has(p.version.trim().toLowerCase()) ? '' : p.version,
    }));
}

/** True when a scan's host identity (IP or reported hostname) is `target`. */
function isTarget(ip: string | undefined, names: (string | undefined)[], target: HostRef, domain: string): boolean {
  if (ip && target.ip && ip === target.ip) return true;
  const name = target.name.toLowerCase();
  const fqdn = domain ? `${name}.${domain.toLowerCase()}` : null;
  return names.some((n) => {
    const v = n?.toLowerCase();
    return !!v && v !== ip && (v === name || v === fqdn || (!!target.ip && v === target.ip));
  });
}

const REPORT_HEADER = /^Nmap scan report for (?:(\S+) \()?([^\s)]+)\)?/i;

/**
 * The scan of `target` inside a command's output, or null. A single-host scan counts only when it reports
 * `target` (a headerless port list names no host, so the attributed host owns it); a multi-host scan
 * contributes only `target`'s own section.
 */
function scanFor(output: string, target: HostRef, domain: string): CaptureDraft['scan'] {
  const result = detectAndParseScan(output);
  if (!result || result.ports.length === 0 || result.format === 'raw-ports') return null;

  const hosts = parseMultiHostScan(output);
  if (hosts.length > 1) {
    const match = hosts.find((h) => isTarget(h.ip || undefined, h.hostnames, target, domain));
    if (!match) return null;
    // Plain text: analyse the host's own section so its -O lines count and nobody else's do.
    const section = output
      .split(/^(?=Nmap scan report for )/im)
      .find((sec) => {
        const m = sec.match(REPORT_HEADER);
        return m && isTarget(m[2], [m[1], m[2]], target, domain);
      });
    const os = detectOsFromScan({ format: result.format, ports: match.ports, detectedOs: match.os }, section ?? '');
    return { hostId: target.id, ports: toScanPorts(match.ports, result.format), os: os?.os ?? null };
  }

  const reported = result.detectedIp || result.detectedHost || hosts[0]?.ip;
  if (reported && !isTarget(result.detectedIp || hosts[0]?.ip || undefined, [result.detectedHost], target, domain)) return null;
  // Rustscan "Open ip:port" lines for several IPs: which port is whose is not reliable, so no scan.
  const openIps = new Set(Array.from(output.matchAll(/Open\s+((?:\d{1,3}\.){3}\d{1,3}):\d+/g), (m) => m[1]));
  if (openIps.size > 1) return null;
  return { hostId: target.id, ports: toScanPorts(result.ports, result.format), os: detectOsFromScan(result, output.trim())?.os ?? null };
}

/**
 * The ways a scan's output names a port, most telling first: nmap's port row, an XML `<port>`, a gnmap host line,
 * rustscan's `Open ip:port`, and rustscan's `[22,80]` list. `ip` is the scanned host's, which a rustscan line names.
 */
const PORT_FORMS: ((line: string, port: number, protocol: string, ip: string | null) => boolean)[] = [
  (line, port, protocol) => new RegExp(`^\\s*${port}/${protocol}\\s+open`, 'i').test(line),
  (line, port, protocol) => new RegExp(`<port\\s[^>]*protocol="${protocol}"[^>]*portid="${port}"`, 'i').test(line),
  (line, port, protocol) => new RegExp(`(?:^|[\\s,])${port}/open(?:\\|filtered)?/${protocol}/`, 'i').test(line),
  (line, port, protocol, ip) => {
    const named = protocol === 'tcp' ? new RegExp(`\\bOpen\\s+(\\S+):${port}\\b`).exec(line)?.[1] : undefined;
    return named !== undefined && (!ip || named === ip);
  },
  (line, port, protocol) => protocol === 'tcp' && new RegExp(`\\[[\\d,\\s]*\\b${port}\\b[\\d,\\s]*\\]`).test(line),
];

/**
 * The lines of a scan's output (0-based) that the scan of `target` filed its services from (RAV-140): for each of
 * `ports`, the line naming it in the most telling form (nmap's row over rustscan's `Open` line for the same port, so a
 * `rustscan -- -sV` run marks each service once). In a scan of several hosts only `target`'s section counts; a
 * rustscan line counts only for `target`'s IP, a gnmap line only when it names it, and an XML port line, which names
 * no host, not at all when the XML holds several.
 */
export function scanPortLines(
  output: string,
  ports: readonly Pick<ScanPort, 'port' | 'protocol'>[],
  target: HostRef,
  domain: string,
): number[] {
  const lines = output.split('\n');
  let from = 0;
  let to = lines.length;
  const headers = lines.flatMap((l, at) => (REPORT_HEADER.test(l) ? [at] : []));
  if (headers.length > 1) {
    const i = headers.findIndex((at) => {
      const m = lines[at]!.match(REPORT_HEADER)!;
      return isTarget(m[2], [m[1], m[2]], target, domain);
    });
    if (i < 0) return [];
    from = headers[i]!;
    to = headers[i + 1] ?? lines.length;
  }
  const several = (output.match(/<host[\s>]/g) ?? []).length > 1 || (output.match(/^Host:\s/gm) ?? []).length > 1;
  const counts = (line: string) =>
    !(several && /<port\s/.test(line)) && !(several && /^Host:\s/.test(line) && /^Host:\s+(\S+)/.exec(line)?.[1] !== target.ip);
  const out = new Set<number>();
  for (const p of ports) {
    for (const form of PORT_FORMS) {
      let found = -1;
      for (let at = from; at < to && found < 0; at++) {
        if (form(lines[at]!, p.port, p.protocol, target.ip) && counts(lines[at]!)) found = at;
      }
      if (found >= 0) {
        out.add(found);
        break;
      }
    }
  }
  return [...out].sort((a, b) => a - b);
}

export function buildDraft(input: DraftInput): CaptureDraft {
  const { text, hosts, scope, domain, machines } = input;
  const kind = input.kind ?? detectKind(text, input.image !== null, input.library);
  const fallbackRanOn = input.lastRanOn ?? machines[0] ?? '';
  const kaliMachine = machines.find(isKaliLabel);
  const empty = { unknownScopeIps: [] as string[], scan: null };

  const withUnknown = (scanText: string) => {
    const known = new Set(hosts.map((h) => h.ip).filter((ip): ip is string => !!ip));
    return ipsOf(scanText).filter((ip) => ipInScope(ip, scope) && !known.has(ip));
  };

  if (kind === 'command') {
    const blocks: CommandBlock[] = input.blocks ?? splitPaste(text);
    // Which host (terminal spec §7): the prompt's, else the command line's, else, in a caught shell, the shell's.
    const caught = input.caughtShell
      ? caughtShellHost(input.caughtShell, hosts, domain, input.sessionHost, input.outerVariables)
      : null;
    // A command line as attribution reads it: the shell's variables, then the line's own, then `$RHOST` (RAV-377).
    const expanded = (command: string) => withRhost(expandLineVariables(command, input.variables), input.sessionHost);
    const perBlock = blocks.map((b) => {
      const sh = shellHost(b.shell, undefined, hosts, domain);
      if (sh) return [sh];
      const named = namedHostsInLine(expanded(b.command), hosts, domain);
      return named.length === 0 && caught ? [caught] : named;
    });
    const attributed = union(perBlock);

    const hostShell = blocks.map((b) => shellHost(b.shell, undefined, hosts, domain)).find((h) => h);
    const kaliShell = blocks.some((b) => b.shell && isKaliLabel(b.shell));
    const ranOn = hostShell ? hostShell.name : kaliShell && kaliMachine ? kaliMachine : fallbackRanOn;

    const lines = blocks.map((b) => expanded(b.command)).join('\n');
    const scan = attributed.length === 1 ? scanFor(blocks.map((b) => b.output).join('\n'), attributed[0], domain) : null;
    return {
      kind,
      title: commandTitle(blocks, input.library),
      hostIds: attributed.map((h) => h.id),
      ranOn,
      content: { kind: 'command', blocks },
      unknownScopeIps: withUnknown(lines),
      scan,
    };
  }

  const named = hostsNamedIn(text, hosts, domain);
  const first = named[0] ?? null;
  const base = { hostIds: named.map((h) => h.id), ranOn: fallbackRanOn, ...empty };
  const unknownScopeIps = withUnknown(text);

  switch (kind) {
    case 'screenshot': {
      const mime = input.image?.mime ?? 'image/png';
      const fileName = screenshotFileName({
        ip: first?.ip ?? null,
        hostName: first?.name ?? null,
        column: hosts.find((h) => h.id === first?.id)?.column ?? null,
        caption: text,
        mime,
      });
      return {
        ...base,
        kind,
        // The caption's first line names the shot; without one it is just "Screenshot" (never joined to a host).
        title: noteTitle(text) || 'Screenshot',
        content: { kind: 'screenshot', attachmentId: '', caption: text.trim(), fileName },
        unknownScopeIps,
      };
    }
    case 'http': {
      const parts = httpParts(text);
      const attributed = hostsNamedIn(parts.request, hosts, domain)[0] ?? null;
      return {
        ...base,
        hostIds: attributed ? [attributed.id] : [],
        kind,
        title: httpTitle(parts, attributed),
        content: { kind: 'http', request: parts.request, response: parts.response },
        unknownScopeIps,
      };
    }
    case 'flag': {
      // A pasted proof block (whoami; ip a; cat local.txt) ran on the box itself; its interface
      // addresses (broadcast, other NICs) are not boxes to add.
      const found = findFlagInPaste(text);
      const flagKind = found?.flagKind ?? 'local';
      return {
        ...base,
        kind,
        ranOn: found && first ? first.name : base.ranOn,
        title: flagTitle(flagKind),
        content: { kind: 'flag', flagKind, value: found?.value ?? text.trim(), attachmentId: '', proof: found ? text.trim() : null },
        unknownScopeIps: found ? [] : unknownScopeIps,
      };
    }
    default:
      return { ...base, kind: 'note', title: noteTitle(text), content: { kind: 'note', text }, unknownScopeIps };
  }
}
