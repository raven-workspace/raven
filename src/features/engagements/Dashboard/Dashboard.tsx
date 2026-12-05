import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { boardRoute } from "../../../engines/tabs";
import { isDialogOpen, isTypingTarget, useKeydown, useNow } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import type { Engagement } from "../../../types/engagement";
import { Button, DASHBOARD_COLUMN, EmptyState, Input, Kbd, labelClass, queryState, KeyText } from "../../../ui/index";
import { ActiveCard } from "../ActiveCard/ActiveCard";
import { EngagementDialog } from "../EngagementDialog/EngagementDialog";
import type { OpenEngagementDialog } from "../EngagementActions/EngagementActions";
import { PastTable, matchesSearch } from "../PastTable/PastTable";
import { useEngagements } from "../queries";
import { Resume, resumeEngagement } from "../Resume/Resume";
import "./Dashboard.scss";

/** Controls that take ↩ themselves: focus on one of these is not "on the page". */
const CONTROLS =
  'a[href], button, input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="combobox"], [role="listbox"], [role="option"], [role="textbox"], [role="checkbox"], [role="switch"], [tabindex]:not([tabindex="-1"])';

/** True when focus is on the page itself (nothing focused, or a non-control element), not on a control. */
function isPageTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target === document.body || target === document.documentElement) return true;
  return target.closest(CONTROLS) === null;
}

export function Dashboard() {
  const list = useEngagements();
  const [creating, setCreating] = useState(false);
  // The dialog an actions menu's Edit… or Duplicate as new… opened (design §4.6), and the menu's button, which gets
  // focus back when it closes.
  const [acting, setActing] = useState<{ mode: "edit" | "duplicate"; engagement: Engagement; trigger: HTMLElement | null } | null>(null);
  const onEdit: OpenEngagementDialog = (engagement, trigger) => setActing({ mode: "edit", engagement, trigger });
  const onDuplicate: OpenEngagementDialog = (engagement, trigger) => setActing({ mode: "duplicate", engagement, trigger });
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
    if (!resume || e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.defaultPrevented || e.isComposing || isDialogOpen() || !isPageTarget(e.target)) return;
    e.preventDefault();
    void navigate(boardRoute(resume.id));
  });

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

      {queryState([list], "engagements")}

      {list.isSuccess && all.length === 0 ? (
        <EmptyState
          title="No engagements yet"
          body="An engagement holds one exam sim, lab or client job: its scope, hosts, log and findings."
          action={
            <Button variant="primary" onClick={() => setCreating(true)}>
              New engagement <Kbd variant="inline" aria-hidden><KeyText keys={SHORTCUTS.newEngagement} /></Kbd>
            </Button>
          }
        />
      ) : (
        list.isSuccess && (
          <>
            {resume && (
              <section aria-labelledby={resumeId} className="dashboard__section">
                <h2 id={resumeId} className={labelClass}>
                  Resume
                </h2>
                <Resume engagement={resume} now={now} onEdit={onEdit} onDuplicate={onDuplicate} />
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
                    <ActiveCard key={e.id} engagement={e} now={now} onEdit={onEdit} onDuplicate={onDuplicate} />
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
                  <PastTable engagements={shown} now={now} onEdit={onEdit} onDuplicate={onDuplicate} />
                  {shown.length === 0 && (
                    <p className="dashboard__note dashboard__note--inset">No matches for “{q.trim()}”.</p>
                  )}
                </>
              )}
            </section>
          </>
        )
      )}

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
    </div>
  );
}
