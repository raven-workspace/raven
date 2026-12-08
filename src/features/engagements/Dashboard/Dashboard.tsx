import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { boardRoute } from "../../../engines/tabs";
import { isDialogOpen, isFreeKey, isPageTarget, isTypingTarget, useKeydown, useNow } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import type { Engagement } from "../../../types/engagement";
import { Button, DASHBOARD_COLUMN, Input, Kbd, labelClass, queryState, KeyText, Wordmark } from "../../../ui/index";
import { ActiveCard } from "../ActiveCard/ActiveCard";
import { EngagementDialog } from "../EngagementDialog/EngagementDialog";
import type { EngagementActionHandlers } from "../EngagementActions/EngagementActions";
import { PastTable, matchesSearch } from "../PastTable/PastTable";
import { useEngagements } from "../queries";
import { Resume, resumeEngagement } from "../Resume/Resume";
import { useArchive } from "../useArchive";
import "./Dashboard.scss";

export function Dashboard() {
  const list = useEngagements();
  const [creating, setCreating] = useState(false);
  // The dialog an actions menu's Edit… or Duplicate as new… opened (design §4.6), and the menu's button, which gets
  // focus back when it closes.
  const [acting, setActing] = useState<{ mode: "edit" | "duplicate"; engagement: Engagement; trigger: HTMLElement | null } | null>(null);
  // Archive and Unarchive live here and nowhere inside an engagement (design §4.9).
  const archiving = useArchive();
  const actions: EngagementActionHandlers = {
    onEdit: (engagement, trigger) => setActing({ mode: "edit", engagement, trigger }),
    onDuplicate: (engagement, trigger) => setActing({ mode: "duplicate", engagement, trigger }),
    onArchive: archiving.archive,
    onUnarchive: archiving.unarchive,
  };
  const [q, setQ] = useState("");
  const now = useNow();
  const activeId = useId();
  const resumeId = useId();
  const navigate = useNavigate();
  const pastId = useId();

  const all = list.data ?? [];
  // The last active engagement takes the Resume box, and isn't repeated in Active (design §4.3).
  const resume = resumeEngagement(all);
  const active = all.filter((e) => e.status === "active" && e !== resume);
  const past = all.filter((e) => e.status === "archived");
  const shown = past.filter((e) => matchesSearch(e, q));

  useKeydown((e) => {
    if (!matches(SHORTCUTS.newEngagement, e)) return;
    // Same rules as the number keys: not while typing, not over a dialog.
    if (!e.defaultPrevented && !isTypingTarget(e.target) && !isDialogOpen()) {
      e.preventDefault();
      setCreating(true);
    }
  });

  // ↩ resumes when the page itself has focus: not in search, not on a button, link or any other control (design §4.8).
  useKeydown((e) => {
    if (!resume || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    if (!isFreeKey(e) || !isPageTarget(e.target)) return;
    e.preventDefault();
    void navigate(boardRoute(resume.id));
  });

  const dialogs = (
    <>
      <EngagementDialog open={creating} onOpenChange={setCreating} />
      {acting && (
        <EngagementDialog
          key={`${acting.mode}:${acting.engagement.id}`}
          open
          onOpenChange={() => setActing(null)}
          {...(acting.mode === "edit" ? { engagement: acting.engagement } : { duplicateOf: acting.engagement })}
          onCloseAutoFocus={(ev) => {
            ev.preventDefault();
            acting.trigger?.focus();
          }}
        />
      )}
      {archiving.dialog}
    </>
  );

  // First run (design §4.7): no engagement at all, active or past. The wordmark, what an engagement is, and the two ways
  // in, centred in the frame, in place of the whole view.
  if (list.isSuccess && all.length === 0) {
    return (
      <div data-testid="app-root" className="first-run">
        <div className="first-run__content">
          <Wordmark className="first-run__wordmark" />
          <h1 className="first-run__title">No engagements yet</h1>
          <p className="first-run__body">
            An engagement holds one exam sim, lab or client job: its scope, hosts, log and findings.
          </p>
          <div className="first-run__actions">
            <Button variant="primary" size="md" onClick={() => setCreating(true)}>
              New engagement <Kbd variant="inline" aria-hidden><KeyText keys={SHORTCUTS.newEngagement} /></Kbd>
            </Button>
            <Button variant="ghost" size="md" onClick={() => void navigate("/manual")}>
              Open the Manual
            </Button>
          </div>
        </div>
        {dialogs}
      </div>
    );
  }

  return (
    <div data-testid="app-root" className="dashboard"
      style={{ maxWidth: DASHBOARD_COLUMN.max, paddingInline: DASHBOARD_COLUMN.inset }}>
      <header className="dashboard__head">
        <h1 className="dashboard__title">Engagements</h1>
        {/* One primary per view: ghost while Resume shows, primary when there is no Resume (design §4.2). */}
        <Button variant={resume ? "ghost" : "primary"} onClick={() => setCreating(true)}>
          New engagement <Kbd variant="inline" aria-hidden><KeyText keys={SHORTCUTS.newEngagement} /></Kbd>
        </Button>
      </header>

      {archiving.message && (
        <p role="alert" className="dashboard__error">
          {archiving.message}
        </p>
      )}

      {queryState([list], "engagements")}

      {list.isSuccess && (
        <>
          {resume && (
            <section aria-labelledby={resumeId} className="dashboard__section">
              <h2 id={resumeId} className={labelClass}>
                Resume
              </h2>
              <Resume engagement={resume} now={now} actions={actions} />
            </section>
          )}

          <section aria-labelledby={activeId} className="dashboard__section">
            <h2 id={activeId} className={labelClass}>
              Active
            </h2>
            {active.length === 0 ? (
              <p className="dashboard__note">
                {resume ? "Nothing else active." : "Nothing active. Archived engagements are below."}
              </p>
            ) : (
              <div className="dashboard__cards">
                {active.map((e) => (
                  <ActiveCard key={e.id} engagement={e} now={now} actions={actions} />
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby={pastId} className="dashboard__section dashboard__section--past">
            <div className="dashboard__head">
              <h2 id={pastId} className={labelClass}>
                Past
              </h2>
              <div className="dashboard__search">
                <Input
                  type="search"
                  aria-label="Search past engagements"
                  placeholder="Search name or client"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
            </div>
            {past.length === 0 ? (
              <p className="dashboard__note">Archived engagements show here.</p>
            ) : (
              <>
                <PastTable engagements={shown} now={now} actions={actions} />
                {shown.length === 0 && (
                  <p className="dashboard__note dashboard__note--inset">No matches for “{q.trim()}”.</p>
                )}
              </>
            )}
          </section>
        </>
      )}

      {dialogs}
    </div>
  );
}
