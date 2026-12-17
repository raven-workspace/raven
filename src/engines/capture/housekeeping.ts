import { firstSegment } from '../library/matcher';

/**
 * Shell builtins that only keep the shell itself in order (terminal spec §7). A command line made of nothing else is
 * noise in the Log, which feeds the report. `ls` and `cat` are not here: they are often what proves something.
 */
export const HOUSEKEEPING_COMMANDS: readonly string[] = ['cd', 'pwd', 'clear', 'exit', 'history', 'export', 'alias', 'source'];

/** A segment of a command line and the separator after it (`&&`, `||`, `;`, `|`, or '' at the end or a comment). */
type SplitSegment = { segment: string; separator: string };

/**
 * The command line split at `;`, `&&`, `||` and `|` outside quotes, `$(…)` and backticks (`firstSegment`), up to a
 * comment, keeping each separator, and `tail`: the comment or trailing whitespace after the last segment. Joined back
 * up, they are the line.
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

/** The command line's segments, split at `;`, `&&`, `||` and `|` outside quotes and command substitutions, up to a comment. */
export function commandSegments(line: string): string[] {
  return splitLine(line).parts.map((p) => p.segment);
}

export const firstWord = (segment: string) => segment.trim().split(/\s+/)[0] ?? '';

/**
 * Whether a segment only keeps the shell in order: it runs a housekeeping builtin (`cd loot`), or it is made only of
 * `NAME=value` words (`IP=10.0.0.5`, `A=1 B=2`), which bash and zsh treat as `export` does for the rest of the line
 * (RAV-379). The prefix form `IP=10.0.0.5 nmap …` runs `nmap`, so it isn't. Nor is an assignment whose value is a
 * command substitution, bare or after `export` (`HOSTS=$(nmap -sn 10.0.0.0/24)`): the shell runs the command inside
 * it first, so the line touched something (RAV-382).
 */
export function isHousekeeping(segment: string): boolean {
  const first = firstWord(segment);
  if (first === 'export') return !assignsSubstitution(segment);
  return HOUSEKEEPING_COMMANDS.includes(first) || (isAssignmentsOnly(segment) && !assignsSubstitution(segment));
}

/**
 * The segment of a command line that says what it aims at: the first one that isn't housekeeping, so
 * `cd loot && nmap 192.0.2.20` reads `nmap 192.0.2.20` (RAV-137). A line made only of housekeeping reads its first.
 */
export function targetSegment(line: string): string {
  return commandSegments(line).find((s) => firstWord(s) && !isHousekeeping(s)) ?? firstSegment(line);
}

/**
 * The segments of a command line that aren't housekeeping, in order: what the library reads for checklist ticks and
 * exam rules, so `nmap 192.0.2.20 && nxc smb 192.0.2.20` ticks both commands' goals and `cd x && msfconsole …` is
 * seen (RAV-374). Empty for a line made only of housekeeping.
 */
export function workSegments(line: string): string[] {
  return commandSegments(line).filter((s) => firstWord(s) && !isHousekeeping(s));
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
/** Whether every word of a segment is a `NAME=value` assignment (`IP=10.0.0.5`, `A=1 B="two words"`). */
function isAssignmentsOnly(segment: string): boolean {
  const words = segment.match(SHELL_WORD) ?? [];
  return words.length > 0 && words.every((w) => ASSIGNMENT_WORD.test(w));
}

/** Whether any `NAME=value` word of a segment assigns a value holding a command substitution. */
function assignsSubstitution(segment: string): boolean {
  return (segment.match(SHELL_WORD) ?? []).some((w) => holdsSubstitution(ASSIGNMENT_WORD.exec(w)?.[2] ?? ''));
}

/**
 * Whether a value holds a command substitution, `$(…)` or backticks, outside single quotes, as bash and zsh read it:
 * `$(cat a)`, `"$(cat a)"` and `` `cat a` `` do, `'$(cat a)'` and `\$(cat a)` don't. `$((…))` is arithmetic and runs
 * no command, so it doesn't, unless it holds a substitution of its own.
 */
function holdsSubstitution(value: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (ch === '\\') i++;
    else if (ch === '`') return true;
    else if (ch === '$' && value[i + 1] === '(') {
      if (value[i + 2] !== '(') return true;
      i += 2;
    } else if (ch === quote) quote = null;
    else if (!quote && (ch === "'" || ch === '"')) quote = ch;
  }
  return false;
}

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

/**
 * One variable a segment of a line sets (a value) or unsets (null): `list` counts the `;`s before the segment,
 * `segment` counts the segments before it, and `conditional` says whether an `&&` or `||` comes right before it, so
 * the shell may have skipped it.
 */
type Change = { name: string; value: string | null; list: number; segment: number; conditional: boolean };

/**
 * What a command line does with its variables: the line as read, each change it makes in order, its `;` lists (the
 * last one, and those with an `||`), and the index of its last segment.
 */
type LineWalk = {
  expanded: string;
  changes: Change[];
  lists: { last: number; withOr: Set<number> };
  lastSegment: number;
};

function walkLine(line: string, seed: ReadonlyMap<string, string>): LineWalk {
  const vars = new Map(seed);
  const changes: Change[] = [];
  const withOr = new Set<number>();
  const { parts, tail } = splitLine(line);
  let out = '';
  let before = '';
  let list = 0;
  let last = 0;
  let index = -1;
  for (const { segment: raw, separator } of parts) {
    index++;
    const segment = vars.size ? substitute(raw, vars) : raw;
    const conditional = before === '&&' || before === '||';
    if (before === '||') withOr.add(list);
    if (before !== '|' && separator !== '|') {
      for (const [name, value] of assignmentsIn(segment) ?? []) {
        vars.set(name, value);
        changes.push({ name, value, list, segment: index, conditional });
      }
      for (const name of unsetIn(segment) ?? []) {
        vars.delete(name);
        changes.push({ name, value: null, list, segment: index, conditional });
      }
    }
    out += segment + separator;
    last = list;
    before = separator;
    if (separator === ';') list++;
  }
  return { expanded: out + tail, changes, lists: { last, withOr }, lastSegment: index };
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
 * line's own earlier variables expanded in it, quotes dropped), or null for one it `unset`s or may have changed
 * (RAV-377). Assignments in a pipeline or the prefix form (`IP=10.0.0.5 nmap $IP`) change nothing, as in the shell.
 *
 * bash and zsh run a segment after `&&` only when the one before it succeeded, and after `||` only when it failed, so a
 * change behind either counts only when the line's `exitCode` tells: in the line's last `;` list, joined only by `&&`,
 * exit 0 means every segment ran. Any other code means the change's segment didn't run only when it is the line's last
 * segment: with an `&&` segment after it, that later segment may be the one that failed. Otherwise (a failing exit
 * with a segment after the change, an `||` in that list, an earlier list, or no exit code, as for a caught shell's
 * command) the variable may or may not have changed, so it reads as unset. Empty when the line sets nothing.
 */
export function lineVariableChanges(
  line: string,
  session: ReadonlyMap<string, string>,
  exitCode: number | null,
): Map<string, string | null> {
  const { changes, lists, lastSegment } = walkLine(line, session);
  const out = new Map<string, string | null>();
  const told = (c: Change) =>
    exitCode !== null &&
    c.list === lists.last &&
    !lists.withOr.has(c.list) &&
    (exitCode === 0 || c.segment === lastSegment);
  for (const c of changes) {
    if (!c.conditional) out.set(c.name, c.value);
    else if (!told(c)) out.set(c.name, null);
    else if (exitCode === 0) out.set(c.name, c.value);
  }
  return out;
}
