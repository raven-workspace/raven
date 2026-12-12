import { firstSegment } from '../library/matcher';

/**
 * Shell builtins that only keep the shell itself in order (terminal spec §7). A command line made of nothing else is
 * noise in the Log, which feeds the report. `ls` and `cat` are not here: they are often what proves something.
 */
export const HOUSEKEEPING_COMMANDS: readonly string[] = ['cd', 'pwd', 'clear', 'exit', 'history', 'export', 'alias', 'source'];

/** A segment of a command line and the separator after it (`&&`, `||`, `;`, `|`, or '' at the end or a comment). */
type SplitSegment = { segment: string; separator: string };

/**
 * The command line split at unquoted `;`, `&&`, `||` and `|`, up to a comment, keeping each separator, and `tail`:
 * the comment or trailing whitespace after the last segment. Joined back up, they are the line.
 */
function splitLine(line: string): { parts: SplitSegment[]; tail: string } {
  const parts: SplitSegment[] = [];
  let rest = line;
  while (rest.trim()) {
    const segment = firstSegment(rest);
    rest = rest.slice(segment.length);
    const separator = rest.startsWith('#') ? '' : (/^(?:&&|\|\||;|\|)/.exec(rest)?.[0] ?? '');
    parts.push({ segment, separator });
    rest = rest.slice(separator.length);
    if (rest.startsWith('#')) break;
  }
  return { parts, tail: rest };
}

/** The command line's segments, split at unquoted `;`, `&&`, `||` and `|`, up to a comment. */
export function commandSegments(line: string): string[] {
  return splitLine(line).parts.map((p) => p.segment);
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

/**
 * A shell word: unquoted text, quoted runs and command substitutions, joined (`IP="10.0.0.5"` and
 * `IP=$(cat target.txt)` are one word each).
 */
const SHELL_WORD = /(?:[^\s'"$`]+|\$\([^)]*\)|`[^`]*`|\$|"[^"]*"|'[^']*')+/g;
const ASSIGNMENT_WORD = /^([A-Za-z_]\w*)=(.*)$/s;
const NAME = /^[A-Za-z_]\w*$/;
/**
 * `$NAME` and `${NAME}`: shell variables, not command placeholders, so the braces are classes rather than the
 * placeholder grammar's escapes (as `$RHOST`'s in `attribution.ts`).
 */
const VARIABLE = /\$(?:([A-Za-z_]\w*)|[{]([A-Za-z_]\w*)[}])/g;
/** A single-quoted run, a double-quoted run, or a variable outside quotes. */
const QUOTED_OR_VARIABLE = /'[^']*'|"[^"]*"|\$(?:[A-Za-z_]\w*|[{][A-Za-z_]\w*[}])/g;

/** The segment with the variables `vars` holds substituted, except inside single quotes, as bash and zsh do. */
function substitute(segment: string, vars: Map<string, string>): string {
  const one = (m: string, a?: string, b?: string) => vars.get(a ?? b ?? '') ?? m;
  return segment.replace(QUOTED_OR_VARIABLE, (m) => (m.startsWith("'") ? m : m.replace(VARIABLE, one)));
}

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
 * The variables an `unset` segment clears: `unset IP`, `unset -v IP PORT`. Null for any other segment, and for
 * `unset -f`, which clears functions.
 */
function unsetIn(segment: string): string[] | null {
  const words = segment.match(SHELL_WORD) ?? [];
  if (words[0] !== 'unset') return null;
  const names: string[] = [];
  for (const word of words.slice(1)) {
    if (word === '-v') continue;
    if (!NAME.test(word)) return null;
    names.push(word);
  }
  return names;
}

/** What a command line does with its variables: the line as read, and what it leaves set or unset (null). */
type LineWalk = { expanded: string; changes: Map<string, string | null> };

function walkLine(line: string, seed: ReadonlyMap<string, string>): LineWalk {
  const vars = new Map(seed);
  const changes = new Map<string, string | null>();
  const { parts, tail } = splitLine(line);
  let out = '';
  let before = '';
  for (const { segment: raw, separator } of parts) {
    const segment = vars.size ? substitute(raw, vars) : raw;
    if (before !== '|' && separator !== '|') {
      for (const [name, value] of assignmentsIn(segment) ?? []) {
        vars.set(name, value);
        changes.set(name, value);
      }
      for (const name of unsetIn(segment) ?? []) {
        vars.delete(name);
        changes.set(name, null);
      }
    }
    out += segment + separator;
    before = separator;
  }
  return { expanded: out + tail, changes };
}

const NO_VARIABLES: ReadonlyMap<string, string> = new Map();

/**
 * The command line with `$NAME` and `${NAME}` replaced, in each segment, by the value an earlier segment of the same
 * line assigned (RAV-375): `export IP=10.0.0.5 && nmap -p- $IP` reads `export IP=10.0.0.5 && nmap -p- 10.0.0.5`, as
 * bash and zsh run the `export` first. Left to right, so a later assignment overrides an earlier one, and a value may
 * use an earlier variable. An assignment in a pipeline (`IP=10.0.0.5 | …`) runs in a subshell and sets nothing here.
 * Unset variables, single-quoted text and everything after a comment are left as they are.
 *
 * `session` holds the variables the shell already had from earlier lines (RAV-377): they read as set from the line's
 * start, until the line assigns or `unset`s them.
 */
export function expandLineVariables(line: string, session: ReadonlyMap<string, string> = NO_VARIABLES): string {
  return walkLine(line, session).expanded;
}

/**
 * What a command line leaves its shell's variables as, by name: the value it last assigned (with `session`'s and the
 * line's own earlier variables expanded in it, quotes dropped), or null for one it `unset`s (RAV-377). Assignments in a
 * pipeline or the prefix form (`IP=10.0.0.5 nmap $IP`) change nothing, as in the shell. Empty when the line sets
 * nothing.
 */
export function lineVariableChanges(line: string, session: ReadonlyMap<string, string> = NO_VARIABLES): Map<string, string | null> {
  return walkLine(line, session).changes;
}
