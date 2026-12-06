import type { Ref } from "react";
import { cx } from "../../../lib/cx";
import { labelClass } from "../../../ui/index";
import { Cell } from "../../engagements/StatusStrip/StatusStrip";
import type { PublishedReportCells } from "../useReportCells";
import "./ReportCells.scss";

const HOUR = 3_600_000;
const MIN = 60_000;

/** Drop steps (useFitStrip): Targets ready first, then Due in. The file name and To do stay. */
export const REPORT_DROP = { ready: 1, due: 2 } as const;
export const REPORT_LAST_DROP = 2;

/** Time left until the report is due: "21h 12m", or "Overdue". */
export function dueIn(dueAt: number, now: number): string {
  const left = dueAt - now;
  if (left <= 0) return "Overdue";
  return `${Math.floor(left / HOUR)}h ${Math.floor((left % HOUR) / MIN)}m`;
}

/**
 * The report's cells, in the status bar's cells 1–7 while the Report tab is in front (design §1.5, §5.7): Report and
 * the file name (amber while the OSID is invalid), Due in (amber when overdue; labs have no due time and hide it),
 * Targets ready, and To do. To do moves focus to the open tab's To do list and never opens a panel, so it has no
 * `aria-expanded` and no tooltip.
 *
 * A group, and never live: the status bar is a live region, but the countdown ticks and the counts change as you
 * write, so `aria-live="off"` keeps them from being announced. `innerRef` and `className` are the container's: the
 * strip around it measures them (useFitStrip) and lays them out.
 */
export function ReportCells({
  report,
  now,
  innerRef,
  className,
}: {
  report: PublishedReportCells;
  now: number;
  innerRef?: Ref<HTMLDivElement>;
  className?: string;
}) {
  const c = report.cells;
  return (
    <div ref={innerRef} role="group" aria-label="Report status" aria-live="off" className={className}>
      <Cell label="Report" value={c.fileName} tone={c.osidValid ? undefined : "warn"} />
      {c.dueAt !== null && <Cell label="Due in" value={dueIn(c.dueAt, now)} step={REPORT_DROP.due} tone={c.dueAt <= now ? "warn" : undefined} />}
      <Cell label="Targets ready" value={`${c.ready}/${c.targets}`} step={REPORT_DROP.ready} />
      <button type="button" aria-label={`To do ${c.todo}`} onClick={report.onTodo} className="report-cells__todo">
        <span className={labelClass}>To do</span>
        <span className={cx("report-cells__count", c.todo > 0 && "report-cells__count--todo")}>{c.todo}</span>
      </button>
    </div>
  );
}
