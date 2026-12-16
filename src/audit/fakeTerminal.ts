// Audit mode's stand-in for the terminal's sessions (src-tauri/src/terminal). There is no shell in a browser, so a
// session here is a synthetic one: it greets with the ANSI palette (design spec §2.4) and echoes what is typed, with a
// prompt after each Enter. Enough to see the renderer, its colours, typing and a remount; nothing runs. Each line
// entered finishes as a command, queued for Capture as Rust's `CaptureQueue` queues a real one. It prints nothing,
// except `nmap`, which prints a canned scan of the web host, so Capture's marks and notice can be seen (RAV-130), and
// `cat proof.txt` / `cat local.txt` and `ip a`, which print a synthetic flag and the web host's address, so a proof's
// screenshot, its IP check and Retake can be seen (RAV-222). `clear` clears the screen, so a screen can start at its top.
// `cat proof.txt; clear` prints the flag and then clears the screen and its scrollback, as ncurses' `clear` does, so no
// screenshot can show the flag and the proof's no-screenshot warning can be seen (RAV-308).
// `exit` (or `exit <n>`) ends the session as a shell exiting by itself would, so an ended pane can be seen (RAV-129).
// Prompts and commands carry OSC 133 marks signed with a stand-in secret, as Raven's shell integration prints them;
// a redraw leaves them out, as Rust's does.
import type { AttachedSession, CapturedCommand, ExitEvent, FinishedEvent, SessionInfo, SessionSnapshot, TerminalOutput } from "../types/terminal";

const ESC = "\x1b[";
/** The size a snapshot says a fake session's screen is: the fake keeps none of its own. */
const FAKE_COLS = 80;
const FAKE_ROWS = 24;
const encoder = new TextEncoder();
/**
 * The prompt in the terminal panel's colours (design spec §2.3): `kali@kali` in --muted-2 (ANSI white), the path in
 * --muted (written as true colour: no ANSI colour is it), `$` in --fg (bright white), and the typed command in the
 * default --fg-2.
 */
const PROMPT = `${ESC}37mkali@kali${ESC}0m ${ESC}38;2;168;168;168m~/engagements/lab${ESC}0m ${ESC}97m$${ESC}0m `;

/** A session's stand-in secret, on every mark the integration prints (src-tauri/src/terminal/signed_marks.rs). */
const MARK_SECRET = "0a0d17";
const SECRET = `raven_secret=${MARK_SECRET}`;
const mark = (step: string) => `\x1b]133;${step};${SECRET}\x07`;
/** The prompt between its signed marks: 133;A before, 133;B after. */
const SIGNED_PROMPT = `${mark("A")}${PROMPT}${mark("B")}`;
/** What a redraw draws: the screen without its marks, which libghostty-vt's snapshot doesn't carry. */
const unmarked = (text: string) => {
  let out = text;
  for (let at = out.indexOf("\x1b]133;"); at >= 0; at = out.indexOf("\x1b]133;", at)) {
    const end = out.indexOf("\x07", at);
    out = out.slice(0, at) + (end < 0 ? "" : out.slice(end + 1));
  }
  return out;
};

/** What `nmap` prints here: a synthetic scan of the audit's web host (10.10.20.15), in Nmap's normal output. */
const NMAP_OUTPUT = [
  "Starting Nmap 7.94SVN ( https://nmap.org )",
  "Nmap scan report for 10.10.20.15",
  "Host is up (0.031s latency).",
  "PORT   STATE    SERVICE VERSION",
  "21/tcp filtered ftp",
  "22/tcp open     ssh     OpenSSH 8.2p1 Ubuntu 4ubuntu0.3",
  "80/tcp open     http    Apache httpd 2.4.41",
  "Nmap done: 1 IP address (1 host up) scanned in 41.20 seconds",
];

/** What `cat proof.txt` (or `local.txt`) prints here: a synthetic flag. */
const FLAG_OUTPUT = ["a3f1c9e07b2d4e6f8a0b1c2d3e4f5a6b"];

/** What `ip a` prints here: the web host's address (10.10.20.15), in iproute2's form. */
const IP_A_OUTPUT = [
  "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN group default qlen 1000",
  "    inet 127.0.0.1/8 scope host lo",
  "2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc mq state UP group default qlen 1000",
  "    inet 10.10.20.15/24 brd 10.10.20.255 scope global eth0",
];

/** The canned output of a command line, by what it runs; nothing for anything else. */
function cannedOutput(command: string): string[] {
  const line = command.trim();
  if (/^nmap\b/.test(line)) return NMAP_OUTPUT;
  if (/^cat\s+\S*\b(?:proof|local)\.txt(?:;\s*clear)?$/.test(line)) return FLAG_OUTPUT;
  if (/^ip\s+a(?:ddr)?$/.test(line)) return IP_A_OUTPUT;
  return [];
}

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
    SIGNED_PROMPT,
  ].join("\r\n");
}

interface FakeSession {
  info: SessionInfo;
  /** Everything it has printed, replayed on attach as Rust replays its screen. */
  screen: string;
  out: TerminalOutput | null;
  /** The line typed since the last Enter. */
  line: string;
  /** The attached renderer's number and the bytes it has been sent past its redraw, as Rust counts them. */
  stream: { attach: number; sent: number } | null;
  /** What Capture last kept of its shell variables (Rust `Session::variables`, RAV-377). */
  variables: string;
}

/** Where a finished command's signed marks end in the attached renderer's output (Rust `Shown`). */
type Shown = Pick<FinishedEvent, "attach" | "outputStart" | "outputEnd">;
const NOT_SHOWN: Shown = { attach: null, outputStart: null, outputEnd: null };

/** What a fake session finishes: the command line and, for a test, what it printed and its exit code. */
export type FakeFinished = Partial<Pick<CapturedCommand, "prompt" | "output" | "outputCutShort" | "exitCode" | "caughtShell">> & {
  command: string;
};

let sessions: FakeSession[] = [];
let seq = 0;
let commandSeq = 0;
let attachSeq = 0;
/** Stands in for Rust's run id: a reset is a new app run, whose numbers start again. */
let run = 1;
let finished: CapturedCommand[] = [];
const finishedListeners = new Set<(event: FinishedEvent) => void>();
const exitListeners = new Set<(event: ExitEvent) => void>();

/** The shell exits by itself, as Rust's session thread ends one: the session is removed, then the exit is sent. */
function exit(session: FakeSession, exitCode: number | null) {
  sessions = sessions.filter((s) => s !== session);
  const event: ExitEvent = { sessionId: session.info.id, engagementId: session.info.engagementId, exitCode };
  for (const listener of [...exitListeners]) listener(event);
}

/** `exit` or `exit <n>` typed at the prompt: the status the shell exits with, or null for any other line. */
function exitStatus(command: string): number | null {
  const words = command.trim().split(/\s+/);
  if (words[0] !== "exit" || words.length > 2) return null;
  if (words.length === 1) return 0;
  return /^\d+$/.test(words[1]) ? Number(words[1]) & 0xff : null;
}

function finish(session: FakeSession, command: FakeFinished, shown: Shown = NOT_SHOWN) {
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
    caughtShell: null,
    ...command,
  };
  finished.push(captured);
  const event: FinishedEvent = {
    sessionId: captured.sessionId, engagementId: captured.engagementId, commandId: captured.id, nested: null, ...shown,
  };
  for (const listener of [...finishedListeners]) listener(event);
  return captured.id;
}

function print(session: FakeSession, text: string) {
  session.screen += text;
  const bytes = encoder.encode(text);
  if (session.stream) session.stream.sent += bytes.length;
  session.out?.(bytes);
}

const byteLength = (text: string) => encoder.encode(text).length;

function get(id: string): FakeSession {
  const session = sessions.find((s) => s.info.id === id);
  if (!session) throw new Error("not_found");
  return session;
}

/** Echo typed bytes as a line editor would: Enter prints a fresh prompt, Backspace rubs out one character. */
function echo(session: FakeSession, bytes: Uint8Array) {
  for (const ch of new TextDecoder().decode(bytes)) {
    if (ch === "\r") {
      const command = session.line;
      session.line = "";
      // `exit` ends the shell, as a real one's would: nothing more is printed, and the session goes.
      const status = exitStatus(command);
      if (status !== null) {
        print(session, "\r\n");
        exit(session, status);
        return;
      }
      const output = cannedOutput(command);
      // `clear` clears the screen and puts the next prompt at its top, as a shell's does; after a flag, its scrollback too.
      const printed = command.trim() === "clear"
        ? `${ESC}H${ESC}2J`
        : `${output.map((l) => `${l}\r\n`).join("")}${/;\s*clear$/.test(command.trim()) ? `${ESC}H${ESC}2J${ESC}3J` : ""}`;
      const upToStart = `\r\n${mark(`C;cmdline_url=${encodeURIComponent(command)}`)}`;
      const upToEnd = `${upToStart}${printed}${mark("D;0")}`;
      const stream = session.stream;
      const shown: Shown = stream
        ? { attach: stream.attach, outputStart: stream.sent + byteLength(upToStart), outputEnd: stream.sent + byteLength(upToEnd) }
        : NOT_SHOWN;
      print(session, `${upToEnd}${SIGNED_PROMPT}`);
      // A flag is read on the target: its capture carries a root prompt on the session's host, as a caught shell's would,
      // so it is filed there (the screen keeps the audit prompt).
      const onTarget = output === FLAG_OUTPUT && session.info.hostName ? { prompt: `root@${session.info.hostName}:~# ` } : {};
      finish(session, { command, output: output.join("\n"), ...onTarget }, shown);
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
    attachSeq = 0;
    run += 1;
    finished = [];
  },
  spawn(engagementId: string, hostId: string | null, hostName: string | null, out: TerminalOutput): SessionInfo {
    const info: SessionInfo = { id: `term-${++seq}`, engagementId, hostId, hostName, cwd: "~/engagements/lab", shell: "/bin/zsh" };
    const session: FakeSession = { info, screen: "", out, line: "", stream: null, variables: "" };
    sessions.push(session);
    print(session, greeting());
    return { ...info };
  },
  list: (engagementId: string): SessionInfo[] =>
    sessions.filter((s) => s.info.engagementId === engagementId).map((s) => ({ ...s.info })),
  attach(id: string, out: TerminalOutput): AttachedSession {
    const session = get(id);
    session.out = out;
    // As Rust's redraw: from a reset, then everything so far. Offsets count from after it.
    out(encoder.encode(`\x1bc${unmarked(session.screen)}`));
    session.stream = { attach: ++attachSeq, sent: 0 };
    return { ...session.info, attach: session.stream.attach, markSecret: MARK_SECRET, blank: false };
  },
  /** As Rust's snapshot (RAV-308): the redraw `attach` sends, and the screen's size, leaving the attached renderer be. */
  snapshot(id: string): SessionSnapshot {
    const bytes = encoder.encode(`\x1bc${unmarked(get(id).screen)}`);
    return { cols: FAKE_COLS, rows: FAKE_ROWS, vtBase64: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")) };
  },
  /** Print `text` in a session, as its shell's output would. */
  print: (id: string, text: string) => print(get(id), text),
  write: (id: string, bytes: Uint8Array) => echo(get(id), bytes),
  resize: (id: string) => void get(id),
  close(id: string) {
    get(id);
    sessions = sessions.filter((s) => s.info.id !== id);
  },
  setVariables(id: string, variables: string) {
    get(id).variables = variables;
  },
  variables: (id: string): string => get(id).variables,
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
  /** End a session as its shell exiting by itself would, with `exitCode` (null for a shell a signal killed). */
  exit: (id: string, exitCode: number | null) => exit(get(id), exitCode),
  onExit(listener: (event: ExitEvent) => void): () => void {
    exitListeners.add(listener);
    return () => void exitListeners.delete(listener);
  },
};
