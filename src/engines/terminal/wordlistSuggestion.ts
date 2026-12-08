// The Arsenal suggestion (design spec §2.3, RAV-220): when the line typed at a prompt ends with a tool's wordlist flag,
// the wordlist the Arsenal passes that tool after that flag. The Arsenal's commands are the only source: a wordlist is
// a literal path under a wordlists or SecLists folder that one of its commands passes after a flag, as
// `ffuf -u http://{TARGET_IP}/FUZZ -w /usr/share/seclists/Discovery/Web-Content/raft-medium-directories.txt` passes
// that file after ffuf's `-w`. A `{WORDLIST}` placeholder names no file, so it suggests nothing.
//
// The suggestion is offered, never typed: like fish's and zsh-autosuggestions' grey preview, it shows after the cursor
// and reaches the shell only through Insert. No key takes it, so Tab stays the shell's completion (design spec §3.5,
// question 11).

import type { LibraryCommand } from "../library/types";

/** A wordlist one Arsenal command passes a tool after a flag. */
export interface WordlistUse {
  /** The command's program, as typed: `ffuf`, `gobuster`. */
  tool: string;
  /** The flag the path follows, as written: `-w`, `--wordlist`. */
  flag: string;
  /** What joins the flag to the path: a space (`-w /…`) or `=` (`--wordlist=/…`). */
  joiner: " " | "=";
  /** The words between the program and the flag (`dir`, `-u`, `http://{TARGET_IP}/`), to tell `gobuster dir` from
   *  `gobuster dns`. */
  words: string[];
  path: string;
}

/**
 * A path the suggestion may type: absolute, in a wordlists or SecLists folder, and made only of characters a shell
 * takes as one plain word, so Insert never needs quoting and can type nothing but the path.
 */
const WORDLIST_PATH = /^\/[A-Za-z0-9._/+-]+$/;
const WORDLIST_FOLDER = /\/(?:wordlists|seclists)\//i;
const FLAG = /^-{1,2}[A-Za-z][A-Za-z0-9-]*$/;
const FLAG_WITH_VALUE = /^(-{1,2}[A-Za-z][A-Za-z0-9-]*)=(.+)$/;
/** What starts another command on the same line: the typed line's last command is the one read. */
const COMMAND_BREAK = /&&|\|\||[|;]/;
/** Programs that run the command after them, so `sudo nmap` reads as nmap. */
const WRAPPERS = new Set(["sudo", "proxychains", "proxychains4", "time"]);

const isWordlist = (path: string) => WORDLIST_PATH.test(path) && WORDLIST_FOLDER.test(path);

/** A command's words, with any wrapper before its program dropped. */
function commandWords(command: string): string[] {
  const words = command.trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && WRAPPERS.has(words[0]!)) words.shift();
  return words;
}

/** The wordlists one command line passes, in order. */
function usesIn(command: string): WordlistUse[] {
  const words = commandWords(command);
  const [tool] = words;
  if (!tool) return [];
  const uses: WordlistUse[] = [];
  for (let at = 1; at < words.length; at++) {
    const word = words[at]!;
    const joined = FLAG_WITH_VALUE.exec(word);
    if (joined && isWordlist(joined[2]!)) {
      uses.push({ tool, flag: joined[1]!, joiner: "=", words: words.slice(1, at), path: joined[2]! });
    } else if (FLAG.test(word) && at + 1 < words.length && isWordlist(words[at + 1]!)) {
      uses.push({ tool, flag: word, joiner: " ", words: words.slice(1, at), path: words[at + 1]! });
    }
  }
  return uses;
}

const cache = new WeakMap<readonly LibraryCommand[], WordlistUse[]>();

/**
 * Every wordlist the Arsenal's commands pass a tool, in the Arsenal's order (its preferred commands first). Read once
 * per library: an import makes a new command list.
 */
export function wordlistsFrom(commands: readonly LibraryCommand[]): WordlistUse[] {
  const cached = cache.get(commands);
  if (cached) return cached;
  const uses = commands.flatMap((c) => c.template.split("\n").flatMap((line) => line.split(COMMAND_BREAK).flatMap(usesIn)));
  cache.set(commands, uses);
  return uses;
}

/**
 * The wordlist to suggest for the line typed at a prompt, or null. The line must end with a flag and its joiner, as
 * `ffuf -u http://forge.htb/FUZZ -w ` does, and the Arsenal must pass that tool a wordlist after that flag. When it
 * passes several (`gobuster dir` and `gobuster dns` both take `-w`), the one whose command shares the most words with
 * the typed line wins, and the Arsenal's order breaks a tie.
 */
export function suggestWordlist(typed: string, uses: readonly WordlistUse[]): string | null {
  const last = typed.split(COMMAND_BREAK).at(-1) ?? "";
  const joiner = last.at(-1);
  if (joiner !== " " && joiner !== "=") return null;
  const body = last.slice(0, -1);
  // Exactly one joiner: `-w  ` (two spaces) has moved past the flag.
  if (joiner === " " && body.endsWith(" ")) return null;
  const words = commandWords(body);
  const flag = words.at(-1);
  if (words.length < 2 || !flag || !FLAG.test(flag)) return null;
  const typedWords = new Set(words.slice(1, -1));
  let best: WordlistUse | null = null;
  let bestScore = -1;
  for (const use of uses) {
    if (use.tool !== words[0] || use.flag !== flag || use.joiner !== joiner) continue;
    const score = use.words.filter((w) => typedWords.has(w)).length;
    if (score > bestScore) {
      best = use;
      bestScore = score;
    }
  }
  return best?.path ?? null;
}


const TERMINAL_REPLIES = new RegExp(
  "^(?:" +
    [
      "\\x1b\\[[IO]", // focus in, focus out
      "\\x1b\\[\\d+;\\d+R", // cursor position (DSR 6)
      "\\x1b\\[\\d+n", // device status (DSR 5)
      "\\x1b\\[[?>=][\\d;]*c", // device attributes
      "\\x1b\\[\\??[\\d;]*\\$y", // mode reports (DECRQM)
      "\\x1b\\[<\\d+;\\d+;\\d+[Mm]", // SGR mouse
      "\\x1b\\[M[\\s\\S]{3}", // X10 mouse
      "\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)", // OSC replies (colours)
      "\\x1bP[^\\x1b]*\\x1b\\\\", // DCS replies
    ].join("|") +
    ")+$",
);

/**
 * Whether `data`, as xterm.js hands it to the shell, is only the terminal's own replies rather than anything typed:
 * focus in and out (`CSI I`, `CSI O`, once a program turns on focus reporting), cursor-position and device-attribute
 * replies, mode reports, mouse reports, and OSC or DCS replies. Typing takes the suggestion away; these don't, since
 * nothing was typed. A key whose sequence looks like one (Ctrl+F3's `CSI 1;5R` in xterm's old encoding) leaves it up, and still
 * reaches the shell.
 */
export function isTerminalReply(data: string): boolean {
  return TERMINAL_REPLIES.test(data);
}
