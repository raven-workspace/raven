import { Link, useNavigate } from "react-router";
import { cx } from "../../../lib/cx";
import type { Engagement } from "../../../types/engagement";
import { useProgress } from "../../hosts/queries";
import { EMPTY_PROGRESS, KIND_LABEL, aboutParts, hasFlags, relativeTime } from "../format";
import { EngagementActions, type OpenEngagementDialog } from "../EngagementActions/EngagementActions";
import { ProgressStats, WhenLine, hasWhenLine } from "../Progress/Progress";
import "./ActiveCard.scss";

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

      {hasWhenLine(e) ? <WhenLine engagement={e} now={now} scopeClassName="active-card__over" /> : <span />}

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
