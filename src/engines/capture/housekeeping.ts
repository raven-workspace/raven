import { firstSegment } from '../library/matcher';

/**
 * Shell builtins that only keep the shell itself in order (terminal spec §7). A command line made of nothing else is
 * noise in the Log, which feeds the report. `ls` and `cat` are not here: they are often what proves something.
 */
export const HOUSEKEEPING_COMMANDS: readonly string[] = ['cd', 'pwd', 'clear', 'exit', 'history', 'export', 'alias', 'source'];

/** The command line's segments, split at unquoted `;`, `&&`, `||` and `|`, up to a comment. */
export function commandSegments(line: string): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.trim()) {
    const segment = firstSegment(rest);
    out.push(segment);
    rest = rest.slice(segment.length);
    if (rest.startsWith('#')) break;
    rest = rest.replace(/^(?:&&|\|\||;|\|)/, '');
  }
  return out;
}

export const firstWord = (segment: string) => segment.trim().split(/\s+/)[0] ?? '';

/** Whether a segment runs a housekeeping builtin (`cd loot`). */
export const isHousekeeping = (segment: string) => HOUSEKEEPING_COMMANDS.includes(firstWord(segment));

/**
 * The segment of a command line that says what it aims at: the first one that isn't housekeeping, so
 * `cd loot && nmap 192.0.2.20` reads `nmap 192.0.2.20` (RAV-137). A line made only of housekeeping reads its first.
 */
export function targetSegment(line: string): string {
  return commandSegments(line).find((s) => firstWord(s) && !isHousekeeping(s)) ?? firstSegment(line);
}
