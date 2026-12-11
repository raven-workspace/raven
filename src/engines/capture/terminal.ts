import type { CommandBlock } from '../../types/log';
import { firstSegment } from '../library/matcher';
import { detectPrompt, kaliPromptHeader } from '../parse/logPaste';
import { buildDraft, type CaptureDraft, type DraftInput } from './draft';
import { findFlagInPaste } from './flag';

// Capture (docs/specs/terminal.md §7): which finished terminal commands become Log entries, and the command block
// each one is.

/**
 * Shell builtins that only keep the shell itself in order. A command line made of nothing else is noise in the Log,
 * which feeds the report. `ls` and `cat` are not here: they are often what proves something.
 */
export const HOUSEKEEPING_COMMANDS: readonly string[] = ['cd', 'pwd', 'clear', 'exit', 'history', 'export', 'alias', 'source'];

/** The exit code a shell gives a command it can't find: a typo. */
export const COMMAND_NOT_FOUND = 127;

/** Why a finished command is not filed. */
export type CaptureSkip = 'empty' | 'housekeeping' | 'not-found';

/** The command line's segments, split at unquoted `;`, `&&`, `||` and `|`, up to a comment. */
function segments(line: string): string[] {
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

const firstWord = (segment: string) => segment.trim().split(/\s+/)[0] ?? '';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a caught shell's command printed nothing but its shell's "command not found" for the command line's first
 * word: the caught shell's exit code 127 (RAV-159). The wordings are bash's (`bash: nmpa: command not found`, with
 * `line 1:` or a login shell's `-bash`), sh and dash's (`sh: 1: nmpa: not found`), zsh's
 * (`zsh: command not found: nmpa`), cmd.exe's two lines (`'nmpa' is not recognized as an internal or external
 * command,`), and PowerShell's error block (`nmpa : The term 'nmpa' is not recognized as the name of a cmdlet, …`,
 * with or without its `At line:1 char:1` lines, PowerShell 7's `a name of a cmdlet, … executable program`, and
 * Evil-WinRM's, which drops the `nmpa :` before it). Output that names another command, or prints anything else as
 * well, is not.
 */
export function printedCommandNotFound(command: string, output: string): boolean {
  const word = firstWord(segments(command)[0] ?? '');
  if (!word) return false;
  const cmd = escapeRegExp(word);
  const lines = withoutLeadingBlanks(output).text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1) {
    const [line] = lines;
    const unix = [
      new RegExp(`^-?(?:\\S*/)?(?:bash|sh): (?:line \\d+: )?${cmd}: command not found$`),
      new RegExp(`^(?:\\S*/)?(?:sh|dash): \\d+: ${cmd}: not found$`),
      new RegExp(`^(?:\\S*/)?zsh: command not found: ${cmd}$`),
    ];
    if (unix.some((re) => re.test(line))) return true;
  }
  if (lines.length === 2 && lines[0] === `'${word}' is not recognized as an internal or external command,` && lines[1] === 'operable program or batch file.') return true;
  // PowerShell wraps its message to the window's width, so its block is read with each run of whitespace as one space.
  // The echoed command line after `At line:1 char:1` may hold anything but another block's start or end, so two
  // not-found blocks with output between them (`nmpa; whoami; nmpa`) never read as one.
  const block = lines.join(' ').replace(/\s+/g, ' ');
  const powershell = new RegExp(
    `^(?:${cmd} ?: )?The term '${cmd}' is not recognized as (?:the|a) name of a cmdlet, function, script file, or (?:operable|executable) program\\. ` +
      `Check the spelling of the name, or if a path was included, verify that the path is correct and try again\\.` +
      `(?: At line:\\d+ char:\\d+ \\+ (?:(?!The term |At line:|CategoryInfo ).)* \\+ ~+ \\+ CategoryInfo : ObjectNotFound: \\(${cmd}:String\\) \\[\\], CommandNotFoundException ` +
      `\\+ FullyQualifiedErrorId : CommandNotFoundException)?$`,
  );
  return powershell.test(block);
}

/**
 * Why Capture skips a finished command, or null to file it: an empty command line, one made only of housekeeping
 * builtins (`cd`, `cd loot && pwd`; `cd loot && nmap …` is filed), or command not found. Raven's own shell says that
 * with exit code 127. A command a caught shell ran has no exit code (null), so there it is output that is only its
 * shell's "command not found" for the command (`printedCommandNotFound`, RAV-159).
 */
export function captureSkip(command: { command: string; exitCode: number | null; output?: string }): CaptureSkip | null {
  if (!command.command.trim()) return 'empty';
  if (command.exitCode === COMMAND_NOT_FOUND) return 'not-found';
  const words = segments(command.command).map(firstWord).filter(Boolean);
  if (words.length > 0 && words.every((w) => HOUSEKEEPING_COMMANDS.includes(w))) return 'housekeeping';
  if (command.exitCode === null && command.output !== undefined && printedCommandNotFound(command.command, command.output)) return 'not-found';
  return null;
}

/**
 * The `user@host` a shell prompt names, as the log entry tab reads a pasted prompt: Kali's two-line header
 * (`┌──(kali㉿kali)-[~]`) or a `user@host:path$` prompt. Undefined when the prompt names no host.
 */
export function promptShell(prompt: string): string | undefined {
  const lines = prompt.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  for (const line of lines) {
    const header = kaliPromptHeader(line);
    if (header) return header;
  }
  const last = lines[lines.length - 1];
  const detected = last ? detectPrompt(last.trim()) : null;
  return detected && detected.shell.includes('@') ? detected.shell : undefined;
}

/** What Rust's captured output is as a Log entry's output starts: newlines as `\n`, the blank lines it began with
 *  dropped, and how many were. `terminalBlock` and `printedLines` share it, so a mark can't drift a line from the
 *  text the interpreters read. */
function withoutLeadingBlanks(printed: string): { text: string; dropped: number } {
  const text = printed.replace(/\r\n?/g, '\n');
  const lead = /^(?:[ \t]*\n)+/.exec(text)?.[0] ?? '';
  return { text: text.slice(lead.length), dropped: lead.split('\n').length - 1 };
}

/**
 * A captured command's output lines (`terminalBlock`'s, 0-based) as lines of what it printed, which the pane drew from
 * its output start: `terminalBlock` drops the blank lines it began with (RAV-140).
 */
export function printedLines(printed: string, lines: readonly number[]): number[] {
  const { dropped } = withoutLeadingBlanks(printed);
  return lines.map((l) => l + dropped);
}

/** A finished command as the command block a Log entry stores: its line, its output, and the shell its prompt names. */
export function terminalBlock(command: { prompt: string; command: string; output: string }): CommandBlock {
  const shell = promptShell(command.prompt);
  const output = withoutLeadingBlanks(command.output).text.trimEnd();
  return { command: command.command.trim(), output, ...(shell ? { shell } : {}) };
}

/**
 * The draft a finished command is filed from: a command entry, on the host its prompt names, or else the hosts its
 * command line names, or else, for a command a caught shell ran, the caught shell's host (`caughtShellHost`, RAV-165).
 * A command that reads `local.txt` or `proof.txt` and prints the flag is a flag entry instead, as the same text pasted
 * into the log entry tab would be, on the host the command entry would have had: the flag a caught shell's
 * `cat proof.txt` prints is filed on the box its prompt names (RAV-85).
 */
export function terminalDraft(input: DraftInput): CaptureDraft {
  const command = buildDraft({ ...input, kind: 'command' });
  if (!findFlagInPaste(input.text)) return command;
  const flag = buildDraft({ ...input, kind: 'flag' });
  return { ...flag, hostIds: command.hostIds, ranOn: command.ranOn };
}
