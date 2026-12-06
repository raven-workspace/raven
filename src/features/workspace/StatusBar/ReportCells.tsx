import { cx } from "../../../lib/cx";
import { useNow } from "../../../lib/keys";
import { labelClass } from "../../../ui/index";
import { Cell, useFitStrip } from "../../engagements/StatusStrip/StatusStrip";
import { type ReportCells as Cells, useReportCellsStore } from "./useReportCells";
import "./StatusBar.scss";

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
 * `aria-expanded` and no tooltip. A group, not a live region: the countdown ticks and must not be announced each minute.
 */
export function ReportCells({ cells: c, now, onTodo }: { cells: Cells; now: number; onTodo(): void }) {
  return (
    <>
      <Cell label="Report" value={c.fileName} tone={c.osidValid ? undefined : "warn"} />
      {c.dueAt !== null && <Cell label="Due in" value={dueIn(c.dueAt, now)} step={REPORT_DROP.due} tone={c.dueAt <= now ? "warn" : undefined} />}
      <Cell label="Targets ready" value={`${c.ready}/${c.targets}`} step={REPORT_DROP.ready} />
      <button type="button" aria-label={`To do ${c.todo}`} onClick={onTodo} className="status-bar__todo">
        <span className={labelClass}>To do</span>
        <span className={cx("status-cell__value", c.todo > 0 && "status-cell__value--warn")}>{c.todo}</span>
      </button>
    </>
  );
}

/**
 * The engagement shell (the sidebar layout, until the cutover, RAV-90) has no status bar: on the Report it shows the
 * same cells in its strip's place, so the report never draws a strip of its own.
 */
export function ReportCellsStrip({ engagementId }: { engagementId: string }) {
  const now = useNow();
  const published = useReportCellsStore((s) => s.published);
  const report = published?.engagementId === engagementId ? published : null;
  const { outer, inner } = useFitStrip(REPORT_LAST_DROP);
  return (
    <div ref={outer} className="status-strip">
      <div ref={inner} role="group" aria-label="Report status" className="status-strip__parts">
        {report && <ReportCells cells={report.cells} now={now} onTodo={report.onTodo} />}
      </div>
    </div>
  );
}
