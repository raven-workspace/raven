import type { Segment } from "./network";

/** The board's lanes, in order. */
export const BOARD_COLUMNS = [
  "information-gathering",
  "vulnerability-detection",
  "initial-foothold",
  "privilege-escalation",
  "post-exploitation",
  "reporting",
] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];
export type HostOs = "windows" | "linux" | "other";
export type HostAccess = "none" | "user" | "root";

/** Mirrors the Rust `Host`. Timestamps are Unix milliseconds. */
export interface Host {
  id: string;
  engagementId: string;
  name: string;
  ip: string | null;
  os: HostOs | null;
  boardColumn: BoardColumn;
  boardManual: boolean;
  access: HostAccess;
  createdAt: number;
  updatedAt: number;
  dualHomed: boolean;
  /** The column the checklist last derived; a hand placement holds until it changes. */
  boardDerived: BoardColumn | null;
  /** When the user last reviewed this host's access grants; null = never. */
  accessReviewedAt: number | null;
  /** Exam-sim AD set as stored: null = automatic, true/false = set by hand. */
  adSet: boolean | null;
  /** Whether the host counts as part of the AD set (`adSet`, else open 88 and 389). */
  adSetEffective: boolean;
  /**
   * A network segment set on this host alone (design spec §5.2): it leaves its subnet's box for the segment's. Null
   * follows its subnet. The store always sends it; fixtures may leave it out, which reads as null.
   */
  segment?: Segment | null;
  /**
   * The public IPv4 address the host is published on (NAT), shown after its IP on the network map (design spec §5.2).
   * Null when none is known. The store always sends it; fixtures may leave it out, which reads as null.
   */
  publishedIp?: string | null;
  /**
   * When the segment suggested for this host was dismissed (design spec §5.2, Segment suggestions); null when it
   * wasn't, or a segment was set by hand since. The store always sends it; fixtures may leave it out, which reads as null.
   */
  segmentDismissedAt?: number | null;
}

/** Mirrors the Rust `HostInput` (create and full update). */
export interface HostInput {
  name: string;
  ip?: string | null;
  os?: HostOs | null;
  access?: HostAccess;
  /** Absent keeps the current value. */
  dualHomed?: boolean;
  /** Absent keeps the current value; null resets to automatic. */
  adSet?: boolean | null;
}
