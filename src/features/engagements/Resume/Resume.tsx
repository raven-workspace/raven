import { useNavigate } from "react-router";
import { boardRoute, pageOf } from "../../../engines/tabs";
import { shortcut } from "../../../lib/shortcuts";
import type { Engagement } from "../../../types/engagement";
import { Button, Kbd, KeyText } from "../../../ui/index";
import { useEditorTabsStore } from "../../workspace/useEditorTabsStore";
import { useTabLabels } from "../../workspace/useTabLabels";
import { EngagementActions, type OpenEngagementDialog } from "../EngagementActions/EngagementActions";
import { KIND_LABEL, aboutParts, relativeTime } from "../format";
import { ProgressStats, WhenLine } from "../Progress/Progress";
import "./Resume.scss";

/** Resume's key: ↩, when the page itself has focus (design §4.8). */
export const RESUME_KEY = shortcut("↵");

/**
 * The engagement to resume (design §4.3): the active one with the latest activity. None when no active engagement has
 * any activity yet.
 */
export function resumeEngagement(engagements: readonly Engagement[]): Engagement | null {
  let best: Engagement | null = null;
  for (const e of engagements) {
    if (e.status !== "active" || e.lastActivityAt === null) continue;
    if (!best || e.lastActivityAt > (best.lastActivityAt ?? 0)) best = e;
  }
  return best;
}

/** The label of the tab that opening the engagement will show: what tab restore returns, else its board. */
function useLeftOffOn(engagementId: string): string {
  const { label } = useTabLabels(engagementId);
  // Subscribed so the label follows the engagement's tabs; `peek` reads what `restore` would return.
  useEditorTabsStore((s) => s.byEngagement[engagementId]);
  const route = useEditorTabsStore.getState().peek(engagementId) ?? boardRoute(engagementId);
  return label(pageOf(engagementId, route));
}

/**
 * The Resume box (design §4.3): the last active engagement, at the top of the Dashboard. Its name, kind, the tab it was
 * left on and its last activity; the card's progress in one column; then Resume and the actions button. Only the
 * button opens it (the box is no link); ↩ on the page does the same (the Dashboard listens).
 */
export function Resume({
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
  const navigate = useNavigate();
  const leftOff = useLeftOffOn(e.id);
  const about = aboutParts(e);

  return (
    <div className="resume">
      <div className="resume__left">
        <h3 className="resume__name" title={e.name}>
          {e.name}
        </h3>
        <p className="resume__meta">
          <span>{KIND_LABEL[e.kind]}</span>
          {about.map((v, i) => (
            <span key={i} title={v}>
              {v}
            </span>
          ))}
          <span title={`Left off on ${leftOff}`}>
            Left off on <span className="resume__tab">{leftOff}</span>
          </span>
          {e.lastActivityAt !== null && (
            <span>
              Last activity <span className="resume__ago">{relativeTime(e.lastActivityAt, now)}</span>
            </span>
          )}
        </p>
      </div>

      <div className="resume__progress">
        <WhenLine engagement={e} now={now} />
        <ProgressStats engagement={e} />
      </div>

      <div className="resume__actions">
        <Button variant="primary" size="md" onClick={() => void navigate(boardRoute(e.id))}>
          Resume <Kbd variant="inline" aria-hidden><KeyText keys={RESUME_KEY} /></Kbd>
        </Button>
        <EngagementActions engagement={e} onEdit={onEdit} onDuplicate={onDuplicate} />
      </div>
    </div>
  );
}
