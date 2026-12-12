import type { CaughtShell } from '../types/terminal';
import { expandLineVariables, targetSegment } from './capture/housekeeping';

/** A host as attribution sees it. */
export type HostRef = { id: string; name: string; ip: string | null };

const IP_LIKE = /^\d{1,3}(\.\d{1,3}){3}$/;
const PREFIX = /^\d{1,3}$/;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i;
/**
 * IPv4s as whole tokens. A CIDR (`10.0.0.0/24`) or a range (`10.0.0.1-50`, `10.0.0.1-10.0.0.6`) is not a host:
 * an IP touching `-` or followed by `/digits` never attributes. Nor is an IP inside a file name or path
 * (`scans/10.0.0.5/full.nmap`, `10.0.0.5_full.txt`, `out/10.0.0.5.txt`): no word character, `.` or `-` around it,
 * and no path segment before it (`dir/`); a URL's `://` and a UNC `//IP` are fine. `:port`, `@`, `,`, quotes, `=` and a URL path after it attribute.
 */
export const HOST_IP = /(?<![\w.-])(?<![\w.-]\/)(?:\d{1,3}\.){3}\d{1,3}(?![\w-]|\.\w|\/\d)/g;
/** A line that excludes hosts names them without targeting them, so it attributes no host at all. */
const EXCLUDE = /(^|\s)--?exclude(file)?(?=[\s=]|$)/i;
/** Name tokens: split on whitespace, quotes and / @ : , = ( ) [ ] ; */
const TOKEN_SPLIT = /[\s'"/@:,=()[\];]+/;
const KALI_WORD = /(^|[^a-z0-9])kali([^a-z0-9]|$)/i;

/** True when a label (shell prompt, ran-on) names the attacker box: the word `kali`, case-insensitive. */
export function isKaliLabel(label: string): boolean {
  return KALI_WORD.test(label);
}

export function ipsIn(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(HOST_IP), (m) => m[0]));
}

/**
 * Hosts named in `text`: by IP as a whole token, or by a token equal to the host name (or
 * `<name>.<engagement domain>`). A token ending in `$` is a machine account, never a host; a filename like
 * `ms01.txt` is not a token match.
 */
export function hostsNamedIn(text: string, hosts: HostRef[], domain: string): HostRef[] {
  const ips = ipsIn(text);
  const tokens = new Set(
    text
      .split(TOKEN_SPLIT)
      .filter((t) => t && !t.endsWith('$'))
      .map((t) => t.toLowerCase()),
  );
  return hosts.filter((h) => (h.ip && ips.has(h.ip)) || [...tokens].some((t) => namesHostByName(t, h, domain)));
}

/** Whether a lower-case token is a host's name, or `<name>.<engagement domain>`. A name that is an IP never counts. */
export function namesHostByName(token: string, host: HostRef, domain: string): boolean {
  const name = host.name.trim().toLowerCase();
  if (!name || IP_LIKE.test(name)) return false;
  return token === name || (!!domain && token === `${name}.${domain.trim().toLowerCase()}`);
}

/** An IPv6 address: one to eight groups of one to four hex digits, at most one `::` (a zone `%eth0` allowed). */
function isIpv6(text: string): boolean {
  const address = text.replace(/%\w+$/, '');
  const halves = address.split('::');
  if (halves.length > 2) return false;
  const groups = halves.map((h) => (h ? h.split(':') : []));
  if (!groups.flat().every((g) => IPV6_GROUP.test(g))) return false;
  const count = groups.flat().length;
  return halves.length === 2 ? count < 8 : count === 8;
}

/**
 * Whether `text` is an IP address or a CIDR on its own: an IPv4 address (`10.10.11.5`, `10.10.11.0/24`) or an IPv6
 * one (`fe80::1`, `dead:beef::/64`). Not a hash or a MAC that happens to hold colons (`500:aad3…:31d6…`, `00:11:22:33:44:55`).
 */
export function isAddressOrCidr(text: string): boolean {
  const [address = '', prefix, extra] = text.trim().split('/');
  if (extra !== undefined || (prefix !== undefined && !PREFIX.test(prefix))) return false;
  if (IP_LIKE.test(address)) return prefix === undefined || Number(prefix) <= 32;
  return isIpv6(address) && (prefix === undefined || Number(prefix) <= 128);
}

/** A line that excludes hosts (`--exclude`, `--excludefile`) names them without targeting them. */
export function excludesHosts(line: string): boolean {
  return EXCLUDE.test(targetSegment(expandLineVariables(line)));
}

/**
 * `$RHOST` and `${RHOST}`: the host a terminal session is pinned to (terminal spec §7). `$RHOSTS` is another name. A
 * shell variable, not a command placeholder, so its braces are classes rather than the placeholder grammar's escapes.
 */
const RHOST = /\$(?:RHOST(?!\w)|[{]RHOST[}])/g;

/**
 * The line with `$RHOST` / `${RHOST}` replaced by the session's host (its IP, else its name), so attribution reads it
 * as naming that host. With no session host the line is unchanged: `$RHOST` then names nothing.
 */
export function withRhost(line: string, sessionHost: HostRef | null | undefined): string {
  const value = sessionHost ? sessionHost.ip || sessionHost.name.trim() : '';
  return value ? line.replace(RHOST, value) : line;
}

/**
 * A terminal command line as attribution reads it (terminal spec §7): the variables its shell set on earlier lines
 * (RAV-377), then the ones the line itself assigns (RAV-375), then `$RHOST`.
 */
export function expandedLine(
  line: string,
  variables: ReadonlyMap<string, string> | undefined,
  sessionHost: HostRef | null | undefined,
): string {
  return withRhost(expandLineVariables(line, variables), sessionHost);
}

/**
 * Hosts an attacker-side command line aims at: those named in its first segment that isn't housekeeping
 * (`cd loot && nmap 192.0.2.20` names 192.0.2.20, RAV-137), with variables an earlier segment of the line assigns
 * expanded (`export IP=192.0.2.20 && nmap $IP`, RAV-375); none when it excludes hosts.
 */
export function namedHostsInLine(line: string, hosts: HostRef[], domain: string): HostRef[] {
  const segment = targetSegment(expandLineVariables(line));
  return excludesHosts(line) ? [] : hostsNamedIn(segment, hosts, domain);
}

/** `$NAME` or `${NAME}` outside single quotes: a shell variable the stored line leaves for the shell to expand. */
const SHELL_VARIABLE = /\$(?:[A-Za-z_]\w*|[{][A-Za-z_]\w*[}])/;

/**
 * Hosts a stored command line aims at, for what reads a Log entry after its save (auto-tick, exam rules, cleanup):
 * the hosts it names, and, while it still holds a shell variable once its own assignments are expanded (`$RHOST`, or
 * `$IP` from an earlier line, RAV-377), the entry's own hosts too, which the save filed from what the variable named.
 * So `nxc smb 10.10.11.6 $IP` counts for both hosts it was filed on. None when the line excludes hosts.
 */
export function hostsAimedAt(line: string, hosts: HostRef[], domain: string, entryHosts: readonly HostRef[]): HostRef[] {
  const named = namedHostsInLine(line, hosts, domain);
  const variable = SHELL_VARIABLE.test(expandLineVariables(line).replace(/'[^']*'/g, ''));
  if (!variable || excludesHosts(line)) return named;
  const ids = new Set(named.map((h) => h.id));
  return [...named, ...entryHosts.filter((h) => !ids.has(h.id))];
}

/**
 * The host a caught shell is on (terminal spec §7, RAV-165), which its commands at a prompt naming no host are filed
 * on when their command line names none either. It is the host the latest host-naming prompt in the shell names; a
 * prompt that names the Kali box, an ambiguous name or a host Raven doesn't know means none. With no such prompt, it is
 * the one host the outer command line names (`ssh bob@192.0.2.20`, `evil-winrm -i 192.0.2.5`, with `$RHOST` naming
 * the session's host, and the variables Raven's own shell held when it ran expanded: `ssh bob@$IP`, RAV-377), or, when
 * that line names none (`nc -lvnp 4444`), the listener's peer. Null when nothing resolves to exactly one host.
 */
export function caughtShellHost(
  shell: CaughtShell,
  hosts: HostRef[],
  domain: string,
  sessionHost: HostRef | null | undefined,
  outerVariables?: ReadonlyMap<string, string>,
): HostRef | null {
  if (shell.promptHost) {
    const host = resolveOne(shell.promptHost, hosts, domain);
    return typeof host === 'string' ? null : host;
  }
  const named = namedHostsInLine(expandedLine(shell.outerCommand, outerVariables, sessionHost), hosts, domain);
  if (named.length > 0) return named.length === 1 ? named[0] : null;
  const peer = shell.peer ? hostsNamedIn(shell.peer, hosts, domain) : [];
  return peer.length === 1 ? peer[0] : null;
}

/**
 * The one host a shell label or `ranOn` names. 'kali' = the attacker box (the word `kali` anywhere); 'ambiguous' =
 * more than one host; 'none' = names nothing (a label then falls back to `ranOn`).
 */
function resolveOne(label: string, hosts: HostRef[], domain: string): HostRef | 'kali' | 'ambiguous' | 'none' {
  const text = label.trim();
  if (!text) return 'none';
  if (isKaliLabel(text)) return 'kali';
  const found = hostsNamedIn(text, hosts, domain);
  if (found.length === 0) return 'none';
  return found.length === 1 ? found[0] : 'ambiguous';
}

/**
 * The machine a block ran on: shell label first, then `ranOn`. A Kali or ambiguous label stops the fallback. 'kali' for
 * the attacker box, the host for a target, null when neither names exactly one.
 */
export function shellSource(shell: string | undefined, ranOn: string | undefined, hosts: HostRef[], domain: string): HostRef | 'kali' | null {
  const fromShell = resolveOne(shell ?? '', hosts, domain);
  const found = fromShell !== 'none' ? fromShell : resolveOne(ranOn ?? '', hosts, domain);
  return found === 'none' || found === 'ambiguous' ? null : found;
}

/** Shell label first, then `ranOn`. A Kali or ambiguous label stops the fallback. */
export function shellHost(shell: string | undefined, ranOn: string | undefined, hosts: HostRef[], domain: string): HostRef | null {
  const found = shellSource(shell, ranOn, hosts, domain);
  return found === 'kali' ? null : found;
}
