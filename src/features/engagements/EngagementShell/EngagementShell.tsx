import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Outlet, useMatch, useNavigate, useParams } from "react-router";
import { api } from "../../../lib/api";
import { reportError } from "../../../lib/lockSignal";
import { isFreeKey, useEscapeTo, useKeydown } from "../../../lib/keys";
import type { Engagement } from "../../../types/engagement";
import { Button, EmptyState, queryState } from "../../../ui/index";
import { syncChecklist } from "../../checklist/sync";
import { HostView } from "../../hosts/HostView/HostView";
import { LogSection } from "../../log/LogSection/LogSection";
import { LogEntrySheet } from "../../capture/LogEntrySheet/LogEntrySheet";
import { NotesPanel } from "../../notes/NotesPanel/NotesPanel";
import { useNotesStore } from "../../notes/useNotesStore";
import { useLogEntryStore } from "../../capture/useLogEntryStore";
import { cx } from "../../../lib/cx";
import { EngagementHeader } from "../EngagementHeader/EngagementHeader";
import { Sidebar } from "../Sidebar/Sidebar";
import { StatusStrip } from "../StatusStrip/StatusStrip";
import { SECTIONS, SectionView, sectionPath, type SectionId } from "../sections/sections";
import { engagementKey, engagementsKey } from "../queries";
import { ReportCellsStrip } from "../../workspace/ReportCellsStrip/ReportCellsStrip";
import "./EngagementShell.scss";

/**
 * Layout for `/e/:id/*`: sidebar, header, status strip and the routed section. In the workspace shell
 * (`layout="workspace"`) the frame around the page is the shell's, so this renders only the page and the engagement's
 * keys, sync and panels.
 */
export function EngagementShell({ layout = "sidebar" }: { layout?: "sidebar" | "workspace" }) {
  const { id = "", hostId, section } = useParams();
  // The Board (the engagement's index route) can be wider than the editor, which then scrolls sideways (design §2.6).
  const board = useMatch("/e/:id") !== null || section === "board";
  const qc = useQueryClient();
  const navigate = useNavigate();
  const openLogEntry = useLogEntryStore((s) => s.openLogEntry);
  // Arsenal, Manual and Payloads as editor tabs (workspace shell): full pages with their own landmark and layout.
  const reference = [useMatch("/e/:id/arsenal"), useMatch("/e/:id/payloads"), useMatch("/e/:id/manual/*")].some((m) => m !== null);
  // Pages whose panes scroll on their own and run flush to the terminal (design §5.1, the log's entries, §2.7, and the
  // host page's facts and work tab, §2.2): padding 24 24 0. The Engagement checklist's columns (§5.6) take no padding at all.
  const flush =
    [useMatch("/e/:id/f/:findingId"), useMatch("/e/:id/new-finding/*"), useMatch("/e/:id/log/:hostId"), useMatch("/e/:id/h/:hostId")].some((m) => m !== null) ||
    section === "findings" ||
    section === "log" ||
    section === "checklist";
  const query = useQuery({
    queryKey: engagementKey(id),
    queryFn: () => api.engagementGet(id),
    initialData: () => qc.getQueryData<Engagement[]>(engagementsKey)?.find((e) => e.id === id),
  });

  // On open, the checklist sync: an imported or older engagement gets its fact ticks, the domain admin cover and its
  // board columns. F-R1: an engagement logged before step 3 has an empty checklist, so its first open in an app run
  // ticks it from its log, before anything else syncs the board. Not blocking: a failure goes to the shared error
  // path (a lock reaches the gate), and the next open tries again.
  useEffect(() => {
    syncChecklist({ engagementId: id, change: { entity: "engagement", id, change: "opened" }, qc }).catch(reportError);
  }, [id, qc]);

  // Esc: host view -> engagement, engagement -> dashboard.
  useEscapeTo(hostId ? `/e/${id}` : "/");
  useKeydown((e) => {
    if (!isFreeKey(e)) return;
    if (e.key === "l" || e.key === "L") {
      // L: the log entry form. From a host view, that host is preselected; the workspace shell opens it as the log
      // entry tab, with Target preselected (useDrawerTabs).
      e.preventDefault();
      openLogEntry({ engagementId: id, hostId: hostId ?? null });
      return;
    }
    if (e.key === "n" || e.key === "N") {
      // N: field notes. In a host view they open on that host. In the workspace shell that opens the notes tab
      // (useDrawerTabs).
      e.preventDefault();
      useNotesStore.getState().toggle(hostId ? "host" : "engagement");
      return;
    }
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= SECTIONS.length) {
      e.preventDefault();
      void navigate(sectionPath(id, SECTIONS[n - 1]!.id));
    }
  });

  if (query.isError && (query.error as { code?: string }).code === "not_found") {
    return (
      <div className="engagement-shell__state">
        <EmptyState
          title="Engagement not found"
          body="It may have been deleted."
          action={<Button onClick={() => void navigate("/")}>Back to engagements</Button>}
        />
      </div>
    );
  }
  if (!query.data) return <div className="engagement-shell__state">{queryState([query], "this engagement")}</div>;
  const e = query.data;
  // On the Report the report's cells (file name, due in, gaps) stand in this strip's place: never two strips stacked.
  const report = section === "report";
  const strip = !report;
  // The network map (design §5.2) and the Engagement checklist's columns (§5.6) run flush to the frame and the terminal:
  // no page padding.
  const padded = strip && section !== "network" && section !== "checklist";
  // The header (not on a host page) and a strip.
  const bars = hostId ? 1 : 2;
  const panels = (
    <>
      <LogEntrySheet engagement={e} />
      <NotesPanel engagement={e} hostId={hostId ?? null} />
    </>
  );

  if (layout === "workspace") {
    // Field notes (design §2.1) and the log entry (§2.5) are editor tabs here, not panels.
    const Page = reference ? "div" : "main";
    return (
      <Page className={cx("engagement-shell__main", padded && !reference && "engagement-shell__main--padded", flush && "engagement-shell__main--flush", board && "engagement-shell__main--board")}>
        <Outlet />
      </Page>
    );
  }

  return (
    <div className="engagement-shell">
      <Sidebar engagementId={id} />
      {/* On a host page the host is the subject: no engagement header; the strip carries the engagement's name. */}
      <div className={cx("engagement-shell__column", bars === 2 && "engagement-shell__column--two-bars")}>
        {!hostId && <EngagementHeader engagement={e} />}
        {report ? <ReportCellsStrip engagementId={e.id} /> : <StatusStrip engagement={e} named={!!hostId} />}
        {/* The Report lays out its own panes edge to edge. */}
        <main className={cx("engagement-shell__main", padded && "engagement-shell__main--padded", board && "engagement-shell__main--board")}>
          <Outlet />
        </main>
      </div>
      {panels}
    </div>
  );
}

/** `e/:id/s/:section`; unknown sections fall back to the board. */
export function SectionRoute() {
  const { section } = useParams();
  const known = SECTIONS.some((s) => s.id === section);
  return <SectionView section={known ? (section as SectionId) : "board"} />;
}

/** `e/:id/h/:hostId`. */
export function HostRoute() {
  const { id = "", hostId = "" } = useParams();
  return <HostView engagementId={id} hostId={hostId} />;
}

/** `e/:id/log/:hostId`: a host's own log (design §2.7), its tab "Log: forge". */
export function HostLogRoute() {
  const { hostId = "" } = useParams();
  return <LogSection key={hostId} hostId={hostId} />;
}
