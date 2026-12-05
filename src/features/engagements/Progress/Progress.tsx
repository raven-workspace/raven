import { cx } from "../../../lib/cx";
import type { Engagement } from "../../../types/engagement";
import { useCleanupCounts } from "../../cleanup/queries";
import { useProgress } from "../../hosts/queries";
import { useThreadCounts } from "../../notes/useThreadCounts";
import {
  EMPTY_PROGRESS,
  dateRange,
  formatDuration,
  hasFlags,
  hasTimebox,
  scopeSummary,
  timeLeft,
  timeboxElapsed,
  timeboxNow,
  timeboxState,
  type TimeboxState,
} from "../format";
import "./Progress.scss";

/** Text colour of a timebox's time left: accent while it runs, muted while paused, amber once the time is up. */
export const TIMEBOX_TEXT: Record<TimeboxState, string> = {
  "not-started": "timebox-text--not-started",
  running: "timebox-text--running",
  paused: "timebox-text--paused",
  over: "timebox-text--over",
};

/** Hairline progress bar of a timebox, coloured like its time left (owner call: the accent shows it running). */
export function TimeBar({ fraction, state }: { fraction: number; state: TimeboxState }) {
  return (
    <div className="time-bar" aria-hidden>
      <div
        className={`time-bar__fill time-bar__fill--${state}`}
        style={{ width: `${Math.round(fraction * 100)}%` }}
      />
    </div>
  );
}

/** One labelled number, like a status-strip cell: "Rooted 2/6". */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span className="engagement-progress__stat">
      <span className="engagement-progress__stat-label">{label}</span>
      <span className="engagement-progress__stat-value">{value}</span>
    </span>
  );
}

/** True when the engagement has a when line: a timebox, dates or a scope. */
export function hasWhenLine(e: Engagement): boolean {
  return hasTimebox(e) || e.startsAt !== null || e.endsAt !== null || scopeSummary(e.scopeCidrs) !== null;
}

/**
 * When and where, on an active card and the Resume box (design §4.3, §4.4): a timed exam sim's timebox line and
 * `TimeBar`, else its dates and scope. Nothing when it has none of them (`hasWhenLine`). `scopeClassName` is the
 * caller's, for where the scope sits (an active card lifts it above its link's layer).
 */
export function WhenLine({ engagement: e, now, scopeClassName }: { engagement: Engagement; now: number; scopeClassName?: string }) {
  if (hasTimebox(e)) return <TimeboxLine engagement={e} now={now} />;
  const scope = scopeSummary(e.scopeCidrs);
  const dated = e.startsAt !== null || e.endsAt !== null;
  if (!dated && !scope) return null;
  return (
    <p className="engagement-progress__when">
      {dated && <span>{dateRange(e.startsAt, e.endsAt, now)}</span>}
      {scope && (
        <span className={cx("engagement-progress__scope", scopeClassName)} title={e.scopeCidrs.join(", ")}>
          {scope}
        </span>
      )}
    </p>
  );
}

/**
 * The progress numbers of an active card and the Resume box: Rooted and Flags for a lab or exam sim with hosts, "No
 * hosts yet" without, then Threads and Cleanup when there are any. A client engagement has no Rooted or Flags (RAV-173).
 */
export function ProgressStats({ engagement: e }: { engagement: Engagement }) {
  const progress = useProgress().data?.[e.id] ?? EMPTY_PROGRESS;
  const threads = useThreadCounts(e.id).total;
  const cleanup = useCleanupCounts().data?.[e.id] ?? 0;
  const scored = hasFlags(e.kind);
  return (
    <p className="engagement-progress__stats">
      {progress.hostsTotal === 0 ? (
        <span className="engagement-progress__no-hosts">No hosts yet</span>
      ) : (
        scored && (
          <>
            <Stat label="Rooted" value={`${progress.hostsRooted}/${progress.hostsTotal}`} />
            <Stat label="Flags" value={`${progress.flagsFound}/${progress.flagsTotal}`} />
          </>
        )
      )}
      {threads > 0 && <Stat label="Threads" value={String(threads)} />}
      {cleanup > 0 && <Stat label="Cleanup" value={String(cleanup)} />}
    </p>
  );
}

function TimeboxLine({ engagement: e, now }: { engagement: Engagement & { timeboxMinutes: number }; now: number }) {
  const clock = timeboxNow(e, now);
  const state = timeboxState(e, now);
  return (
    <div className="engagement-progress__timebox">
      <p className="engagement-progress__stats">
        <Stat label="Timebox" value={formatDuration(e.timeboxMinutes)} />
        <span className={cx("engagement-progress__time-left", TIMEBOX_TEXT[state])}>{timeLeft(e.timeboxStart, e.timeboxMinutes, clock)}</span>
      </p>
      <TimeBar fraction={timeboxElapsed(e.timeboxStart, e.timeboxMinutes, clock)} state={state} />
    </div>
  );
}
