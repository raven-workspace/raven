// Audit mode's stand-in for the terminal's sessions (src-tauri/src/terminal). There is no shell in a browser, so a
// session here is a synthetic one: it greets with the ANSI palette (design spec §2.4) and echoes what is typed, with a
// prompt after each Enter. Enough to see the renderer, its colours, typing and a remount; nothing runs.
import type { SessionInfo, TerminalOutput } from "../types/terminal";

const ESC = "\x1b[";
const encoder = new TextEncoder();
/**
 * The prompt in the terminal panel's colours (design spec §2.3): `kali@kali` in --muted-2 (ANSI white), the path in
 * --muted (written as true colour: no ANSI colour is it), `$` in --fg (bright white), and the typed command in the
 * default --fg-2.
 */
const PROMPT = `${ESC}37mkali@kali${ESC}0m ${ESC}38;2;168;168;168m~/engagements/lab${ESC}0m ${ESC}97m$${ESC}0m `;

/** The greeting: the sixteen ANSI colours, normal then bright, each named, then the prompt. */
function greeting(): string {
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
  const row = (base: number) =>
    names.map((name, i) => `${ESC}${base + i}m${name.padEnd(8)}${ESC}0m`).join(" ");
  return [
    "Audit-mode session: no shell runs here; what you type is echoed.",
    "",
    row(30),
    row(90),
    `${ESC}1mbold${ESC}0m ${ESC}4munderline${ESC}0m ${ESC}7minverse${ESC}0m ${ESC}31;43m[!] red on yellow${ESC}0m`,
    "",
    PROMPT,
  ].join("\r\n");
}

interface FakeSession {
  info: SessionInfo;
  /** Everything it has printed, replayed on attach as Rust replays its screen. */
  screen: string;
  out: TerminalOutput | null;
}

let sessions: FakeSession[] = [];
let seq = 0;

function print(session: FakeSession, text: string) {
  session.screen += text;
  session.out?.(encoder.encode(text));
}

function get(id: string): FakeSession {
  const session = sessions.find((s) => s.info.id === id);
  if (!session) throw new Error("not_found");
  return session;
}

/** Echo typed bytes as a line editor would: Enter prints a fresh prompt, Backspace rubs out one character. */
function echo(session: FakeSession, bytes: Uint8Array) {
  for (const ch of new TextDecoder().decode(bytes)) {
    if (ch === "\r") print(session, `\r\n${PROMPT}`);
    else if (ch === "\x7f") print(session, "\b \b");
    else if (ch >= " ") print(session, ch);
  }
}

export const fakeTerminal = {
  reset() {
    sessions = [];
    seq = 0;
  },
  spawn(engagementId: string, hostId: string | null, hostName: string | null, out: TerminalOutput): SessionInfo {
    const info: SessionInfo = { id: `term-${++seq}`, engagementId, hostId, hostName, cwd: "~/engagements/lab", shell: "/bin/zsh" };
    const session: FakeSession = { info, screen: "", out };
    sessions.push(session);
    print(session, greeting());
    return { ...info };
  },
  list: (engagementId: string): SessionInfo[] =>
    sessions.filter((s) => s.info.engagementId === engagementId).map((s) => ({ ...s.info })),
  attach(id: string, out: TerminalOutput): SessionInfo {
    const session = get(id);
    session.out = out;
    // As Rust's redraw: from a reset, then everything so far.
    out(encoder.encode(`\x1bc${session.screen}`));
    return { ...session.info };
  },
  write: (id: string, bytes: Uint8Array) => echo(get(id), bytes),
  resize: (id: string) => void get(id),
  close(id: string) {
    get(id);
    sessions = sessions.filter((s) => s.info.id !== id);
  },
};
