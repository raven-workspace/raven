// Audit mode's stand-in for the terminal's sessions (src-tauri/src/terminal). There is no shell in a browser, so a
// session here is a synthetic one: it greets with the ANSI palette (design spec §2.4) and echoes what is typed, with a
// prompt after each Enter. Enough to see the renderer, its colours, typing and a remount; nothing runs. Each line
// entered finishes as a command with no output, queued for Capture as Rust's `CaptureQueue` queues a real one.
import type { CapturedCommand, FinishedEvent, SessionInfo, TerminalOutput } from "../types/terminal";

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
  /** The line typed since the last Enter. */
  line: string;
}

/** What a fake session finishes: the command line and, for a test, what it printed and its exit code. */
export type FakeFinished = Partial<Pick<CapturedCommand, "prompt" | "output" | "outputCutShort" | "exitCode">> & { command: string };

let sessions: FakeSession[] = [];
let seq = 0;
let commandSeq = 0;
/** Stands in for Rust's run id: a reset is a new app run, whose numbers start again. */
let run = 1;
let finished: CapturedCommand[] = [];
const finishedListeners = new Set<(event: FinishedEvent) => void>();

function finish(session: FakeSession, command: FakeFinished) {
  const captured: CapturedCommand = {
    id: ++commandSeq,
    key: `run-${run}:${commandSeq}`,
    sessionId: session.info.id,
    engagementId: session.info.engagementId,
    hostId: session.info.hostId,
    prompt: "kali@kali:~/engagements/lab$ ",
    output: "",
    outputCutShort: false,
    exitCode: 0,
    ...command,
  };
  finished.push(captured);
  const event = { sessionId: captured.sessionId, engagementId: captured.engagementId, commandId: captured.id };
  for (const listener of [...finishedListeners]) listener(event);
  return captured.id;
}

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
    if (ch === "\r") {
      print(session, `\r\n${PROMPT}`);
      const command = session.line;
      session.line = "";
      finish(session, { command });
    } else if (ch === "\x7f") {
      print(session, "\b \b");
      session.line = session.line.slice(0, -1);
    } else if (ch >= " ") {
      print(session, ch);
      session.line += ch;
    }
  }
}

export const fakeTerminal = {
  reset() {
    sessions = [];
    seq = 0;
    commandSeq = 0;
    run += 1;
    finished = [];
  },
  spawn(engagementId: string, hostId: string | null, hostName: string | null, out: TerminalOutput): SessionInfo {
    const info: SessionInfo = { id: `term-${++seq}`, engagementId, hostId, hostName, cwd: "~/engagements/lab", shell: "/bin/zsh" };
    const session: FakeSession = { info, screen: "", out, line: "" };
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
  /** Finish a command in a session, as its shell's signed `133;D` would; returns the command's number. */
  finish: (id: string, command: FakeFinished): number => finish(get(id), command),
  /** Every queued finished command, oldest first; they stay queued until acknowledged. */
  pending: (): CapturedCommand[] => [...finished],
  /** Takes the commands numbered `ids` out of the queue. */
  ack(ids: number[]) {
    finished = finished.filter((c) => !ids.includes(c.id));
  },
  onFinished(listener: (event: FinishedEvent) => void): () => void {
    finishedListeners.add(listener);
    return () => void finishedListeners.delete(listener);
  },
};
