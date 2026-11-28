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
