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

/** A finished command waiting for Capture (Rust `CapturedCommand`, src-tauri/src/terminal/capture.rs). */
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
  exitCode: number;
}

/** Sent when a command finishes and waits for Capture (Rust `FinishedEvent`). */
export interface FinishedEvent {
  sessionId: string;
  engagementId: string;
  commandId: number;
}
