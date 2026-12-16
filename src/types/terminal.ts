/** What the webview knows about a session (Rust `SessionInfo`, src-tauri/src/terminal/session.rs). */
export interface SessionInfo {
  id: string;
  engagementId: string;
  /** The host that was Target when it opened; `null` for the engagement alone. */
  hostId: string | null;
  /** The pinned host's name, for the terminal tab. */
  hostName: string | null;
  /** The engagement folder the shell started in. */
  cwd: string;
  /** The shell, as a path. */
  shell: string;
}

/** Where a session's output goes: each batch of bytes Rust sends over its Channel, in order. */
export type TerminalOutput = (bytes: Uint8Array) => void;

/**
 * A finished command waiting for Capture (Rust `CapturedCommand`, src-tauri/src/terminal/capture.rs): one Raven's own
 * shell ran, or one a caught shell ran inside it (`nc -lvnp`, `ssh`), split out by prompt.
 */
export interface CapturedCommand {
  /** Raven's number for the command, unique while the app runs. */
  id: number;
  /** Unique across app runs (the run's id and `id`): the Log entry the command is filed as keeps it (RAV-139). */
  key: string;
  sessionId: string;
  engagementId: string;
  /** The host the session is pinned to (what `$RHOST` names); null for the engagement alone. */
  hostId: string | null;
  /** The prompt it was typed at, as plain text; empty when no signed prompt came before it. */
  prompt: string;
  command: string;
  /** Everything it printed, as plain text. */
  output: string;
  /** The output's start scrolled out of the terminal before the command finished: `output` is what was left. */
  outputCutShort: boolean;
  /** Null for a command a caught shell ran, split from its outer command's output by prompt (RAV-85). */
  exitCode: number | null;
  /** Where the caught shell that ran it was (RAV-165); null for a command Raven's own shell ran. */
  caughtShell: CaughtShell | null;
}

/**
 * Where a caught shell is, as far as its output says (Rust `CaughtShell`): what Capture files a nested command on when
 * its prompt (`bash-5.1$`, `PS C:\>`) and its command line name no host (terminal spec §7, RAV-165).
 */
export interface CaughtShell {
  /** The `user@host` of the latest prompt in the caught shell that named one, the command's own included. */
  promptHost: string | null;
  /** The outer command line holding the caught shell (`ssh bob@192.0.2.20`, `nc -lvnp 4444`). */
  outerCommand: string;
  /** The address a listener printed when the shell connected, before its first prompt. */
  peer: string | null;
}

/** What attaching to a session returns (Rust `Attached`): the session, and the attach's number. */
export interface AttachedSession extends SessionInfo {
  /** Which attach this is: the finished commands whose `attach` names it had their marks sent to this channel. */
  attach: number;
  /** The secret the session's own OSC 133 marks carry, so the pane keeps only those (RAV-130). */
  markSecret: string;
  /**
   * The session has no screen to redraw: a lock's wipe dropped it and no fresh one could be built yet (RAV-83). Its
   * shell runs on; output shows again from the next screen.
   */
  blank: boolean;
}

/** A session's screen and scrollback as a redraw, and the screen's size (Rust `SessionSnapshot`), for a proof screenshot
 *  drawn off screen (RAV-308). */
export interface SessionSnapshot {
  cols: number;
  rows: number;
  /** The redraw's bytes, as an attaching pane's starts with, in base64. */
  vtBase64: string;
}

/** Sent when a session's shell exits by itself and Rust has removed the session (Rust `ExitEvent`). */
export interface ExitEvent {
  sessionId: string;
  engagementId: string;
  /** The shell's exit status; null when it didn't exit normally (a signal killed it). */
  exitCode: number | null;
}

/** Sent when a command finishes and waits for Capture (Rust `FinishedEvent`). */
export interface FinishedEvent {
  sessionId: string;
  engagementId: string;
  commandId: number;
  /** The attached renderer its marks were sent to (what `terminalAttach` returned); null with none attached. */
  attach: number | null;
  /** Where its signed `133;C` ends in that renderer's output after the redraw; null when it was in the redraw. */
  outputStart: number | null;
  /** Where its signed `133;D` ends, likewise; null with no renderer attached, and for a caught shell's command. */
  outputEnd: number | null;
  /** For a command a caught shell ran, where it is in that renderer's output; null otherwise, or when its place
   *  can't be given (RAV-158). */
  nested: NestedPlace | null;
}

/**
 * Where a command a caught shell ran is in an attached renderer's output (Rust `ShownNested`, RAV-158). It has no
 * signed marks of its own, so its place is given from its outer command's.
 */
export interface NestedPlace {
  /** Where the outer command's signed `133;C` ends, as `outputStart` counts it. */
  outerStart: number;
  /** The logical line its output starts on, counted from the row that `133;C` was drawn on (0): a soft-wrapped line
   *  is one line. */
  firstLine: number;
  /** How much output Rust had sent when it was filed: once the pane has drawn this much, its rows are all there. */
  drawnBy: number;
}
