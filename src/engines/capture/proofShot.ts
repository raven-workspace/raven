import type { HostOs } from '../../types/host';
import type { FlagKind } from '../../types/log';
import { hasIp, isWindowsHost } from '../report/proof';

// Proof (design spec §2.3): with Session Capture on, a flag a finished command prints is saved with a screenshot of
// its pane, taken right then. Proof needs the host's IP in the same shot, so the pane's text is checked for it.

/**
 * The host a proof screenshot must show (§2.3: the Target host's): the Target host, or with no Target the flag entry's
 * host. Undefined when neither is known.
 */
export function proofHost<H extends { id: string }>(hosts: readonly H[], targetId: string | null, entryHostIds: readonly string[]): H | undefined {
  const id = targetId ?? entryHostIds[0] ?? null;
  return hosts.find((h) => h.id === id);
}

/**
 * The IP a proof screenshot must show: the proof host's (`proofHost`). Null when that host isn't known or has no IP:
 * then there is nothing to check.
 */
export function proofIp(
  hosts: readonly { id: string; ip: string | null }[],
  targetId: string | null,
  entryHostIds: readonly string[],
): string | null {
  const ip = proofHost(hosts, targetId, entryHostIds)?.ip?.trim();
  return ip ? ip : null;
}

/** Whether the proof host (`proofHost`) is Windows, by the report checklist's own rule; false when it isn't known. */
export function proofOnWindows(
  hosts: readonly { id: string; os: HostOs | null }[],
  targetId: string | null,
  entryHostIds: readonly string[],
): boolean {
  const host = proofHost(hosts, targetId, entryHostIds);
  return host ? isWindowsHost(host) : false;
}

/**
 * The IP the shot is missing: `ip` when the pane's text (what the screenshot shows) doesn't show it whole, else null.
 * With no IP to check, nothing is missing.
 */
export function missingIp(paneText: string, ip: string | null): string | null {
  return ip && !hasIp(paneText, ip) ? ip : null;
}

/**
 * What a proof's notice says (§2.3): "proof.txt captured to forge, with a screenshot". `where` is the hosts its entry
 * went on, by short name; null (still loading, or deleted since) names no place.
 */
export function proofNoticeText(flagKind: FlagKind, where: string | null): string {
  return `${flagKind}.txt captured${where ? ` to ${where}` : ''}, with a screenshot`;
}

/**
 * The IP-missing warning (§2.3) in its parts: the words before the command, the command (shown in mono), and after.
 * The command is the one for the host's OS: `ipconfig` on Windows, `ip a` otherwise (RAV-311).
 */
export function proofWarning(ip: string, windows: boolean): { before: string; command: string; after: string } {
  return { before: `The screenshot doesn\u2019t show ${ip}. Run `, command: windows ? 'ipconfig' : 'ip a', after: ', then retake.' };
}

/** The IP-missing warning as one line of text: "The screenshot doesn't show 10.10.11.42. Run ip a, then retake." */
export function proofWarningText(ip: string, windows: boolean): string {
  const { before, command, after } = proofWarning(ip, windows);
  return `${before}${command}${after}`;
}

/** What a proof saved with no screenshot says (RAV-308): none could be made, from a pane or off screen. */
export const NO_SHOT_TEXT = 'No screenshot: the terminal wasn\u2019t showing';
