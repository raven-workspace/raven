import type { Engagement, EngagementKind } from "../../types/engagement";
import type { Progress } from "../../types/log";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const DEFAULT_TIMEBOX_MINUTES = 23 * 60 + 45;

export const KIND_LABEL: Record<EngagementKind, string> = {
  "exam-sim": "exam sim",
  lab: "lab",
  client: "client",
};

/** "23h 45m". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${m}m`;
}

/**
 * An open terminal session's state, as the close-out prompt lists it (design spec §4.9): "idle" at a prompt, or how
 * long its command has run: "running, 45s", "running, 12m", "running, 1h 12m".
 */
export function sessionState(runningSecs: number | null): string {
  if (runningSecs === null) return "idle";
  if (runningSecs < 60) return `running, ${runningSecs}s`;
  const minutes = Math.floor(runningSecs / 60);
  return `running, ${minutes < 60 ? `${minutes}m` : formatDuration(minutes)}`;
}

/** Remaining time of a timebox: "14h 10m left", "Time's up" or "Not started". */
export function timeLeft(timeboxStart: number | null, timeboxMinutes: number, now: number): string {
  if (timeboxStart === null || now < timeboxStart) return "Not started";
  const remaining = timeboxStart + timeboxMinutes * MIN - now;
  if (remaining <= 0) return "Time's up";
  const h = Math.floor(remaining / HOUR);
  const m = Math.floor((remaining % HOUR) / MIN);
  return `${h}h ${m}m left`;
}

/** Fraction of the timebox used, 0–1 (0 before it starts). */
export function timeboxElapsed(timeboxStart: number | null, timeboxMinutes: number, now: number): number {
  if (timeboxStart === null || now <= timeboxStart || timeboxMinutes <= 0) return 0;
  return Math.min(1, (now - timeboxStart) / (timeboxMinutes * MIN));
}

type TimeboxPause = Pick<Engagement, "timeboxPausedMs" | "timeboxPausedAt">;

/**
 * The timebox's own clock: real time minus the time spent paused, frozen while paused. Pass it as `now`
 * to `timeLeft` and `timeboxElapsed`.
 */
export function timeboxNow(e: TimeboxPause, now: number): number {
  return Math.min(now, e.timeboxPausedAt ?? now) - e.timeboxPausedMs;
}

export type TimeboxState = "not-started" | "running" | "paused" | "over";

/** Where an exam sim's timebox stands right now. */
export function timeboxState(
  e: TimeboxPause & Pick<Engagement, "timeboxStart"> & { timeboxMinutes: number },
  now: number,
): TimeboxState {
  const left = timeLeft(e.timeboxStart, e.timeboxMinutes, timeboxNow(e, now));
  if (left === "Not started") return "not-started";
  if (left === "Time's up") return "over";
  return e.timeboxPausedAt !== null ? "paused" : "running";
}

/** An exam sim with a timebox shows time remaining instead of dates. */
export function hasTimebox(e: Pick<Engagement, "kind" | "timeboxMinutes">): e is typeof e & { timeboxMinutes: number } {
  return e.kind === "exam-sim" && e.timeboxMinutes !== null;
}

/** Whether the engagement keeps score in rooted hosts and flags: labs and exam sims do, a client engagement does not. */
export function hasFlags(kind: EngagementKind): boolean {
  return kind !== "client";
}

export function shortDate(ms: number, withYear: boolean): string {
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
  });
}

/** "Nov 10 – Nov 14"; the year appears only when it isn't this year. */
export function dateRange(startsAt: number | null, endsAt: number | null, now: number = Date.now()): string {
  const thisYear = new Date(now).getFullYear();
  const off = (ms: number) => new Date(ms).getFullYear() !== thisYear;
  if (startsAt !== null && endsAt !== null) {
    const withYear = off(startsAt) || off(endsAt);
    return `${shortDate(startsAt, withYear)} – ${shortDate(endsAt, withYear)}`;
  }
  if (startsAt !== null) return `From ${shortDate(startsAt, off(startsAt))}`;
  if (endsAt !== null) return `Until ${shortDate(endsAt, off(endsAt))}`;
  return "No dates";
}

/** "just now", "12m ago", "3h ago", "2d ago", then a date. */
export function relativeTime(ms: number, now: number = Date.now()): string {
  const d = Math.max(0, now - ms);
  if (d < MIN) return "just now";
  if (d < HOUR) return `${Math.floor(d / MIN)}m ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h ago`;
  if (d < 30 * DAY) return `${Math.floor(d / DAY)}d ago`;
  return shortDate(ms, new Date(ms).getFullYear() !== new Date(now).getFullYear());
}

export const EMPTY_PROGRESS: Progress = { hostsTotal: 0, hostsRooted: 0, flagsFound: 0, flagsTotal: 0 };

/** Scope as "10.20.0.0/22" or "10.20.0.0/22 +2"; null when empty. */
export function scopeSummary(cidrs: string[]): string | null {
  if (cidrs.length === 0) return null;
  return cidrs.length === 1 ? cidrs[0]! : `${cidrs[0]} +${cidrs.length - 1}`;
}

// ---- form <-> Unix ms, in local time ----

const pad = (n: number) => String(n).padStart(2, "0");

/** Unix ms → `<input type="date">` value ("2026-11-10"), local time. */
export function toDateInput(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `<input type="date">` value → Unix ms at local midnight; "" → null. */
export function fromDateInput(v: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}

/** Unix ms → `<input type="datetime-local">` value ("2026-11-10T09:30"), local time. */
export function toDateTimeInput(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms);
  return `${toDateInput(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `<input type="datetime-local">` value → Unix ms, local time; "" → null. */
export function fromDateTimeInput(v: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}

/** Scope textarea → list: one entry per line, trimmed, a `#` comment (a segment label) dropped, blanks dropped. */
export function parseScope(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.split("#")[0].trim())
    .filter((l) => l !== "");
}

/** The local time of day as HH:MM. */
export const clockTime = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** A file size as the close-out says it: "512 B", "18 KB", "3.3 MB", "1.2 GB" (1024-based, as Finder's binary sizes). */
export function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return u === 0 ? `${n} B` : `${n.toFixed(n < 10 ? 1 : 0)} ${units[u]}`;
}

/** After the kind, who it's for and the sub-label: plain metadata, as on the engagement's own header. */
export function aboutParts(e: Engagement): string[] {
  return [e.kind === "client" ? e.client : null, e.subLabel].filter((v): v is string => !!v);
}
