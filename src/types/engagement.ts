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
