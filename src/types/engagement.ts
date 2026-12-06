export type EngagementKind = "exam-sim" | "lab" | "client";
export type EngagementStatus = "active" | "archived";

/** Mirrors the Rust `Engagement`. Timestamps are Unix milliseconds. */
export interface Engagement {
  id: string;
  name: string;
  kind: EngagementKind;
  client: string | null;
  subLabel: string | null;
  scopeCidrs: string[];
  domain: string | null;
  startsAt: number | null;
  endsAt: number | null;
  timeboxStart: number | null;
  timeboxMinutes: number | null;
  status: EngagementStatus;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number | null;
  lastRanOn: string | null;
  /** The host holding the Metasploit lock, if any. */
  msfHostId: string | null;
  /** Exam sims: time the timebox has spent paused, not counting a pause still running. */
  timeboxPausedMs: number;
  /** Exam sims: when the running pause began; null while the timebox runs. */
  timeboxPausedAt: number | null;
  /** Capture (terminal spec §7): finished terminal commands are filed as Log entries. On by default. */
  captureOn: boolean;
  /**
   * Every lock also wipes the scrollback of this engagement's terminal sessions (terminal spec §6, SR-5 and SR-7).
   * On by default for client engagements, off for exam sims and labs.
   */
  clearTerminalOnLock: boolean;
}

/** Mirrors the Rust `EngagementFolder`: where the engagement folder is (GLOSSARY), or will be (RAV-108). */
export interface EngagementFolder {
  path: string;
  /** `path` with the home folder written `~`. */
  display: string;
  /** True until the engagement's first session stores the folder: `path` is where it will be, not yet made. */
  planned: boolean;
  /** Stored, but not on disk now: a close-out deleted it (RAV-119), or the owner did. The next session makes it again. */
  missing: boolean;
}

/** Mirrors the Rust `EngagementInput` (create and full update). */
export interface EngagementInput {
  name: string;
  kind: EngagementKind;
  client?: string | null;
  subLabel?: string | null;
  scopeCidrs?: string[];
  domain?: string | null;
  startsAt?: number | null;
  endsAt?: number | null;
  timeboxStart?: number | null;
  timeboxMinutes?: number | null;
}

/** Mirrors the Rust `Skipped`: something in the engagement folder that a close-out won't move, and why. */
export interface SkippedFile {
  path: string;
  size: number;
  /** Over 200 MiB; neither a file nor a symlink (a socket, a FIFO); or a name that isn't valid UTF-8. */
  reason: "tooLarge" | "notAFile" | "name";
}

/** Mirrors the Rust `FolderContents`: what's in the engagement folder that archiving would move into the vault. */
export interface CloseOutFolder {
  path: string;
  display: string;
  /** Files and symlinks that would move. */
  files: number;
  /** Their size in bytes. */
  bytes: number;
  /** Over 1 GiB in all: the prompt says so before moving. */
  large: boolean;
  skipped: SkippedFile[];
  /** Paths already stored from an earlier close-out. Raven never replaces one, so the move is refused. */
  alreadyStored: string[];
}

/** Mirrors the Rust `CloseOutPlan` (RAV-119): what archiving the engagement offers. */
export interface CloseOutPlan {
  /** Null when there's nothing to offer: no folder yet, gone from disk, or empty. Archiving then just archives. */
  folder: CloseOutFolder | null;
  /** The engagement's open terminal sessions, oldest first; while there are any, the move is refused. */
  openSessions: OpenSession[];
}

/** Mirrors the Rust `OpenSession` (RAV-238): one of the engagement's open terminal sessions, as close-out lists it. */
export interface OpenSession {
  id: string;
  /** The host it is pinned to; null for the engagement alone. */
  hostName: string | null;
  /** The shell, as a path. */
  shell: string;
  /** How long the command its shell is running has run, in seconds; null at a prompt. */
  runningSecs: number | null;
}

/** Mirrors the Rust `CloseOutResult`. */
export interface CloseOutResult {
  engagement: Engagement;
  stored: number;
  bytes: number;
  /** Set when every file is in the vault but the folder couldn't be deleted. */
  folderError: string | null;
}

/** Mirrors the Rust `StoredFile`: a file moved into the vault from the engagement folder at close-out. */
export interface StoredFile {
  id: string;
  /** Relative to the engagement folder it came from. */
  path: string;
  kind: "file" | "symlink";
  size: number;
  linkTarget: string | null;
  storedAt: number;
}

/** Mirrors the Rust `ExportResult`. */
export interface StoredFilesExport {
  /** The file written, or the folder made for several. */
  path: string;
  written: number;
  /** Stored paths not written because a folder above them is a symlink or a file; the rest were exported. */
  skipped: SkippedExport[];
}

/** Mirrors the Rust `SkippedExport`: a stored file Export all left out, and what was in the way. */
export interface SkippedExport {
  path: string;
  /** What is where a folder above it should be. Exported on its own, the file still goes straight in. */
  blockedBy: "symlink" | "file";
}
