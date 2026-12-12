import type { HostRef } from '../attribution';
import type { CaughtShell } from '../../types/terminal';
import { lineVariableChanges } from './housekeeping';

// Session variables (docs/specs/terminal.md §7, RAV-377): `export IP=10.10.11.5` typed on one line, `nmap -p- $IP` on a
// later one. Capture remembers the assignments a shell's typed lines make, while their value names a target, and
// expands them in that shell's later lines before reading their hosts. Memory only: never stored in the vault.

/** The variables one shell holds, by name. */
export type SessionVariables = ReadonlyMap<string, string>;

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\/(?:3[0-2]|[12]?\d))?$/;
const IPV6 = /^(?=.*:.*:)[0-9a-f:]+(?:%\w+)?(?:\/(?:12[0-8]|1[01]\d|\d?\d))?$/i;

/**
 * Whether a value is one Capture keeps: an IPv4 or IPv6 address or CIDR, or the name of a known host (or
 * `<name>.<engagement domain>`). Anything else (a password, a path, a URL) is never kept, so no secret is ever held.
 */
export function namesATarget(value: string, hosts: readonly HostRef[], domain: string): boolean {
  const v = value.trim().toLowerCase();
  if (!v) return false;
  if (IPV4.test(v) || (IPV6.test(v) && !v.includes(':::'))) return true;
  const d = domain.trim().toLowerCase();
  return hosts.some((h) => {
    const name = h.name.trim().toLowerCase();
    return !!name && (v === name || (!!d && v === `${name}.${d}`));
  });
}

/** The scope of Raven's own shell, where a caught shell's outer command line ran. */
export const OWN_SCOPE = 'own';

/**
 * Which shell of a session a command ran in, so variables set in one never expand in another: Raven's own shell, or
 * a caught shell (`ssh`, a reverse shell) by its outer command line and the host its latest prompt names, so an `ssh`
 * hop inside it is a shell of its own and coming back from the hop finds the variables set before it.
 */
export function variableScope(command: { caughtShell: CaughtShell | null }): string {
  const shell = command.caughtShell;
  return shell ? `caught\u0000${shell.outerCommand}\u0000${shell.promptHost ?? ''}` : OWN_SCOPE;
}

/**
 * A shell's variables after one more typed line: each one the line assigns a value that names a target replaces what
 * was there, and each one it assigns anything else or `unset`s is dropped. `null` when the line changes nothing.
 */
export function variablesAfter(
  vars: SessionVariables,
  line: string,
  hosts: readonly HostRef[],
  domain: string,
): Map<string, string> | null {
  const changes = lineVariableChanges(line, vars);
  if (changes.size === 0) return null;
  const next = new Map(vars);
  for (const [name, value] of changes) {
    if (value !== null && namesATarget(value, hosts, domain)) next.set(name, value.trim());
    else next.delete(name);
  }
  return next;
}
