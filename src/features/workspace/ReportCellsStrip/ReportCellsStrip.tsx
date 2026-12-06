import { useNow } from "../../../lib/keys";
import { useFitStrip } from "../../engagements/StatusStrip/StatusStrip";
import { REPORT_LAST_DROP, ReportCells } from "../ReportCells/ReportCells";
import { useReportCells } from "../useReportCells";
import "./ReportCellsStrip.scss";

/**
 * The engagement shell (the sidebar layout, until the cutover, RAV-90) has no status bar: on the Report it shows the
 * report's cells in its strip's place, so the report never draws a strip of its own.
 */
export function ReportCellsStrip({ engagementId }: { engagementId: string }) {
  const now = useNow();
  const report = useReportCells(engagementId);
  const { outer, inner } = useFitStrip(REPORT_LAST_DROP);
  return (
    <div ref={outer} className="report-cells-strip">
      {report && <ReportCells report={report} now={now} innerRef={inner} className="report-cells-strip__cells" />}
    </div>
  );
}
