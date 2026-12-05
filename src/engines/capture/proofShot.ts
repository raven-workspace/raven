import type { FlagKind } from '../../types/log';
import { hasIp } from '../report/proof';

// Proof (design spec §2.3): with Session Capture on, a flag a finished command prints is saved with a screenshot of
// its pane, taken right then. Proof needs the host's IP in the same shot, so the pane's text is checked for it.

/**
 * The IP a proof screenshot must show (§2.3: the Target host's): the Target host's, or with no Target the flag entry's
 * host's. Null when neither host is known or has an IP: then there is nothing to check.
 */
export function proofIp(
  hosts: readonly { id: string; ip: string | null }[],
  targetId: string | null,
  entryHostIds: readonly string[],
): string | null {
  const id = targetId ?? entryHostIds[0] ?? null;
  const ip = hosts.find((h) => h.id === id)?.ip?.trim();
  return ip ? ip : null;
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

/** The IP-missing warning (§2.3) in its parts: the words before the command, the command (shown in mono), and after. */
export function proofWarning(ip: string): { before: string; command: string; after: string } {
  return { before: `The screenshot doesn\u2019t show ${ip}. Run `, command: 'ip a', after: ', then retake.' };
}

/** The IP-missing warning as one line of text: "The screenshot doesn't show 10.10.11.42. Run ip a, then retake." */
export function proofWarningText(ip: string): string {
  const { before, command, after } = proofWarning(ip);
  return `${before}${command}${after}`;
}
