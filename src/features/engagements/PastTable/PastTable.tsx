import { Link, useNavigate } from "react-router";
import { cx } from "../../../lib/cx";
import type { Engagement } from "../../../types/engagement";
import { labelClass } from "../../../ui/index";
import { useProgress } from "../../hosts/queries";
import { EMPTY_PROGRESS, KIND_LABEL, dateRange, hasFlags } from "../format";
import { EngagementActions, type OpenEngagementDialog } from "../EngagementActions/EngagementActions";
import "./PastTable.scss";

/** Case-insensitive match on name and client. */
export function matchesSearch(e: Engagement, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (needle === "") return true;
  return e.name.toLowerCase().includes(needle) || (e.client ?? "").toLowerCase().includes(needle);
}

const COLS = ["Engagement", "Kind", "Dates", "Result", "Report"] as const;

/**
 * How it ended: hosts rooted and flags found, as on the active cards. Nothing to show without hosts, or for a client
 * engagement, which isn't scored in rooted hosts and flags (RAV-173).
 */
function Result({ engagement: e }: { engagement: Engagement }) {
  const p = useProgress().data?.[e.id] ?? EMPTY_PROGRESS;
  if (p.hostsTotal === 0 || !hasFlags(e.kind)) return <span className="past-table__none">—</span>;
  return (
    <span className="past-table__result">
      {(
        [
          ["Rooted", `${p.hostsRooted}/${p.hostsTotal}`],
          ["Flags", `${p.flagsFound}/${p.flagsTotal}`],
        ] as const
      ).map(([label, value]) => (
        <span key={label} className="past-table__stat">
          <span className="past-table__stat-label">{label}</span>
          <span className={cx("past-table__stat-value", label === "Rooted" && p.hostsRooted === p.hostsTotal && "past-table__stat-value--all")}>
            {value}
          </span>
        </span>
      ))}
    </span>
  );
}

/**
 * Archived engagements. A click on a row opens it; the last column holds its actions button (design §4.5), shown while
 * the row is hovered or has focus within.
 */
export function PastTable({
  engagements,
  now,
  onEdit,
  onDuplicate,
}: {
  engagements: Engagement[];
  now: number;
  onEdit: OpenEngagementDialog;
  onDuplicate: OpenEngagementDialog;
}) {
  const navigate = useNavigate();
  return (
    <table className="past-table">
      <colgroup>
        <col className="past-table__col--name" />
        <col className="past-table__col--kind" />
        <col className="past-table__col--dates" />
        <col className="past-table__col--result" />
        <col />
        <col className="past-table__col--actions" />
      </colgroup>
      <thead>
        <tr className="past-table__head-row">
          {COLS.map((c) => (
            <th key={c} scope="col" className={cx("past-table__th", labelClass)}>
              {c}
            </th>
          ))}
          <th scope="col" className="past-table__th past-table__th--actions">
            <span className="past-table__sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {engagements.map((e) => (
          <tr
            key={e.id}
            onClick={() => void navigate(`/e/${e.id}`)}
            className="past-table__row"
          >
            {/* The link carries half the cell's padding, so it is a 28px target and the row keeps its height. */}
            <td className="past-table__cell past-table__cell--name">
              <Link
                to={`/e/${e.id}`}
                title={e.name}
                className="past-table__name"
                onClick={(ev) => ev.stopPropagation()}
              >
                {e.name}
              </Link>
              {e.client && <span className="past-table__client">{e.client}</span>}
            </td>
            <td className="past-table__cell past-table__cell--muted">{KIND_LABEL[e.kind]}</td>
            <td className="past-table__cell past-table__cell--muted past-table__cell--dates">{dateRange(e.startsAt, e.endsAt, now)}</td>
            <td className="past-table__cell">
              <Result engagement={e} />
            </td>
            <td className="past-table__cell past-table__cell--none">—</td>
            <td className="past-table__cell past-table__cell--actions">
              <EngagementActions engagement={e} onEdit={onEdit} onDuplicate={onDuplicate} className="past-table__actions" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
