import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { cx } from "../../../lib/cx";
import type { Engagement } from "../../../types/engagement";
import { useCleanupCounts } from "../../cleanup/queries";
import { useThreadCounts } from "../../notes/useThreadCounts";
import { useProgress } from "../../hosts/queries";
import {
  EMPTY_PROGRESS,
  KIND_LABEL,
  dateRange,
  formatDuration,
  hasFlags,
  hasTimebox,
  relativeTime,
  scopeSummary,
  timeLeft,
  timeboxElapsed,
  timeboxNow,
  timeboxState,
  type TimeboxState,
} from "../format";
import { EngagementActions, type OpenEngagementDialog } from "../EngagementActions/EngagementActions";
import "./ActiveCard.scss";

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
    <span className="active-card-stat">
      <span className="active-card-stat__label">{label}</span>
      <span className="active-card-stat__value">{value}</span>
    </span>
  );
}

/** Above this many hosts the pips stop reading at a glance; the counts carry it alone. */
const MAX_PIPS = 24;

/** One square per host, lit for each rooted one: rooted is held access, so it takes the accent. */
function HostPips({ rooted, total }: { rooted: number; total: number }) {
  if (total === 0 || total > MAX_PIPS) return null;
  return (
    <span aria-hidden className="host-pips">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={cx("host-pips__pip", i < rooted && "host-pips__pip--rooted")} />
      ))}
    </span>
  );
}

/**
 * An active engagement. Five rows, one per job, laid on the parent grid's subgrid so every card's rows line up:
 * name, what it is, when and where, progress, last activity. Rooted and Flags are lab and exam-sim scores, so a client
 * engagement's card leaves out the host pips and both stats, with nothing in their place (RAV-173).
 *
 * The name row ends in the actions button (design §4.4), shown while the card is hovered or has focus within. A button
 * can't sit inside a link, so the card is a `div` and the name is the link, its `::after` covering the card so a click
 * anywhere still opens it; the button sits above that layer. So do the spans with a tooltip (the scope's full list, a
 * cut-short client or sub-label), which the layer would otherwise cover: a click on one opens the card through the
 * card's own click handler, as the PastTable row does.
 */
export function ActiveCard({
  engagement: e,
  now,
  onEdit,
  onDuplicate,
}: {
  engagement: Engagement;
  now: number;
  onEdit: OpenEngagementDialog;
  onDuplicate: OpenEngagementDialog;
}) {
  const lastActivity = e.lastActivityAt;
  const progress = useProgress().data?.[e.id] ?? EMPTY_PROGRESS;
  const scored = hasFlags(e.kind);
  const about = aboutParts(e);
  const navigate = useNavigate();

  return (
    // A click the link's layer didn't take (on a span lifted above it for its tooltip) opens the card too; the link
    // and the actions button handle their own.
    <div
      className="active-card"
      onClick={(ev) => {
        if (!(ev.target as Element).closest("a, button")) void navigate(`/e/${e.id}`);
      }}
    >
      <div className="active-card__top">
        <h3 className="active-card__name">
          <Link
            to={`/e/${e.id}`}
            className="active-card__link"
            data-audit-allow="small-target"
            data-audit-reason="Design spec §4.4: the name is the card's link, and its ::after covers the whole card, so the card is the target"
          >
            {/* The name's tooltip on the text alone: on the link it would show over the whole card, the layer included. */}
            <span title={e.name}>{e.name}</span>
          </Link>
        </h3>
        <EngagementActions engagement={e} onEdit={onEdit} onDuplicate={onDuplicate} className="active-card__actions" />
      </div>

      <p
        className={cx(
          "active-card__about",
          about.length === 1 && "active-card__about--1",
          about.length === 2 && "active-card__about--2",
        )}
      >
        <span>{KIND_LABEL[e.kind]}</span>
        {about.map((v, i) => (
          <span key={i} className={cx("active-card__over", i === about.length - 1 && "active-card__truncate")} title={v}>
            {v}
          </span>
        ))}
      </p>

      {whenLine(e, now) ?? <span />}

      <div className="active-card__progress">
        {scored && <HostPips rooted={progress.hostsRooted} total={progress.hostsTotal} />}
        <ProgressStats engagement={e} />
      </div>

      <p className="active-card__last">
        {lastActivity === null ? (
          "No activity yet"
        ) : (
          <>
            <span>Last activity</span>
            <span className="active-card__ago">{relativeTime(lastActivity, now)}</span>
          </>
        )}
      </p>
    </div>
  );
}

/** After the kind, who it's for and the sub-label: plain metadata, as on the engagement's own header. */
export function aboutParts(e: Engagement): string[] {
  return [e.kind === "client" ? e.client : null, e.subLabel].filter((v): v is string => !!v);
}

/**
 * When and where, as a card's third row (and the Resume box's, design §4.3): a timed exam sim's timebox line and
 * `TimeBar`, else its dates and scope. Null when it has none of them.
 */
export function whenLine(e: Engagement, now: number): ReactNode {
  if (hasTimebox(e)) return <TimeboxLine engagement={e} now={now} />;
  const scope = scopeSummary(e.scopeCidrs);
  const dated = e.startsAt !== null || e.endsAt !== null;
  if (!dated && !scope) return null;
  return (
    <p className="active-card__when">
      {dated && <span>{dateRange(e.startsAt, e.endsAt, now)}</span>}
      {scope && <span className="active-card__over active-card__scope" title={e.scopeCidrs.join(", ")}>{scope}</span>}
    </p>
  );
}

/**
 * The progress numbers of a card (and the Resume box): Rooted and Flags for a lab or exam sim with hosts, "No hosts yet"
 * without, then Threads and Cleanup when there are any. A client engagement has no Rooted or Flags (RAV-173).
 */
export function ProgressStats({ engagement: e }: { engagement: Engagement }) {
  const progress = useProgress().data?.[e.id] ?? EMPTY_PROGRESS;
  const threads = useThreadCounts(e.id).total;
  const cleanup = useCleanupCounts().data?.[e.id] ?? 0;
  const scored = hasFlags(e.kind);
  return (
    <p className="active-card__stats">
      {progress.hostsTotal === 0 ? (
        <span className="active-card__no-hosts">No hosts yet</span>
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
    <div className="active-card__timebox">
      <p className="active-card__stats">
        <Stat label="Timebox" value={formatDuration(e.timeboxMinutes)} />
        <span className={cx("active-card__time-left", TIMEBOX_TEXT[state])}>{timeLeft(e.timeboxStart, e.timeboxMinutes, clock)}</span>
      </p>
      <TimeBar fraction={timeboxElapsed(e.timeboxStart, e.timeboxMinutes, clock)} state={state} />
    </div>
  );
}
