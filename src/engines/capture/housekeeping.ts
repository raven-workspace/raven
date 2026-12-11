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

/** A shell word: unquoted text and quoted runs, joined (`IP="10.0.0.5"` is one word). */
const SHELL_WORD = /(?:[^\s'"]+|"[^"]*"|'[^']*')+/g;
const ASSIGNMENT_WORD = /^([A-Za-z_]\w*)=(.*)$/s;
const NAME = /^[A-Za-z_]\w*$/;
/**
 * `$NAME` and `${NAME}`: shell variables, not command placeholders, so the braces are classes rather than the
 * placeholder grammar's escapes (as `$RHOST`'s in `attribution.ts`).
 */
const VARIABLE = /\$(?:([A-Za-z_]\w*)|[{]([A-Za-z_]\w*)[}])/g;

/**
 * The variables a segment made only of assignments sets: `IP=10.0.0.5`, `A=1 B=2`, `export IP=10.0.0.5` (`export`
 * may also name variables it doesn't assign). Quotes around a value are dropped. Null for any other segment, the prefix
 * form `IP=10.0.0.5 nmap $IP` included: the shell expands `$IP` there before the assignment.
 */
function assignmentsIn(segment: string): [string, string][] | null {
  const words = segment.match(SHELL_WORD) ?? [];
  const exported = words[0] === 'export';
  const rest = exported ? words.slice(1) : words;
  if (rest.length === 0) return null;
  const out: [string, string][] = [];
  for (const word of rest) {
    const m = ASSIGNMENT_WORD.exec(word);
    if (m) out.push([m[1], m[2].replace(/"([^"]*)"|'([^']*)'/g, '$1$2')]);
    else if (!exported || !NAME.test(word)) return null;
  }
  return out;
}

/**
 * The command line with `$NAME` and `${NAME}` replaced, in each segment, by the value an earlier segment of the same
 * line assigned (RAV-375): `export IP=10.0.0.5 && nmap -p- $IP` reads `export IP=10.0.0.5 && nmap -p- 10.0.0.5`, as
 * bash and zsh run the `export` first. Left to right, so a later assignment overrides an earlier one, and a value may
 * use an earlier variable. An assignment in a pipeline (`IP=10.0.0.5 | …`) runs in a subshell and sets nothing here.
 * Unset variables, and everything after a comment, are left as they are.
 */
export function expandLineVariables(line: string): string {
  const vars = new Map<string, string>();
  let out = '';
  let rest = line;
  let before = '';
  while (rest.trim()) {
    const raw = firstSegment(rest);
    const segment = vars.size ? raw.replace(VARIABLE, (m, a?: string, b?: string) => vars.get(a ?? b ?? '') ?? m) : raw;
    out += segment;
    rest = rest.slice(raw.length);
    if (rest.startsWith('#')) break;
    const after = /^(?:&&|\|\||;|\|)/.exec(rest)?.[0] ?? '';
    if (before !== '|' && after !== '|') for (const [name, value] of assignmentsIn(segment) ?? []) vars.set(name, value);
    out += after;
    rest = rest.slice(after.length);
    before = after;
  }
  return out + rest;
}
