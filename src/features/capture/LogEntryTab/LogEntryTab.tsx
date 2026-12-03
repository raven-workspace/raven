import { useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router";
import { LOG_ENTRY_KEY, routeKey } from "../../../engines/tabs";
import type { Engagement } from "../../../types/engagement";
import { Button, fieldLabelClass } from "../../../ui/index";
import { useEngagement } from "../../engagements/queries";
import { tabId } from "../../workspace/EditorTabs/EditorTabs";
import { useEditorTabsStore } from "../../workspace/useEditorTabsStore";
import { useRoute } from "../../workspace/useRoute";
import { LogEntryError, LogEntryFields, LogEntryPaste, LogEntrySave, LogEntryToggles } from "../LogEntryFields/LogEntryFields";
import { KindChips } from "../KindChips/KindChips";
import { useLogEntryForm } from "../useLogEntryForm";
import { useLogEntryStore } from "../useLogEntryStore";
import { LOG_ENTRY_TAB_ID } from "./logEntryTabId";
import "./LogEntryTab.scss";

/**
 * Closes the log entry tab and goes back to the tab that was active when it opened, focusing that tab; if that one has
 * closed since, the tab beside it, as ⌘W picks.
 */
function useLeaveTab(engagementId: string) {
  const navigate = useNavigate();
  const route = useRoute();
  return () => {
    const back = useLogEntryStore.getState().returnRoute;
    const to = useEditorTabsStore.getState().closeAndReturn(engagementId, LOG_ENTRY_KEY, route, back);
    void navigate(to);
    const key = routeKey(engagementId, to);
    if (key) requestAnimationFrame(() => document.getElementById(tabId(key))?.focus());
  };
}

function LogEntryTabForm({ engagement }: { engagement: Engagement }) {
  const pasteRef = useRef<HTMLElement | null>(null);
  const leave = useLeaveTab(engagement.id);
  const form = useLogEntryForm({ engagement, pasteRef, onSaved: leave, onDiscarded: leave });
  const { kind, notice, msfWarning, set } = form;

  // The paste area has focus when the tab opens, so ⌘V lands there and only there.
  useEffect(() => {
    pasteRef.current?.focus();
  }, []);

  return (
    <section id={LOG_ENTRY_TAB_ID} aria-label="New log entry" className="log-entry-tab" onKeyDown={form.onKeyDown}>
      <div className="log-entry-tab__head">
        <div className="log-entry-tab__top">
          <KindChips kind={kind} onChange={(k) => set({ kind: k })} />
          <LogEntryError form={form} />
          <LogEntryToggles form={form} />
          <Button size="sm" onClick={form.discard}>
            Discard
          </Button>
          <LogEntrySave form={form} size="sm" />
        </div>
        {msfWarning && <p className="log-entry-tab__warning">{msfWarning}</p>}
        {notice && <p className="log-entry-tab__notice">{notice}</p>}
      </div>

      <div className="log-entry-tab__body">
        <div className="log-entry-tab__paste">
          <span className={fieldLabelClass} aria-hidden>
            Paste
          </span>
          <LogEntryPaste form={form} fill takesDrop />
        </div>
        <div className="log-entry-tab__fields">
          <LogEntryFields form={form} hostsCombobox />
        </div>
      </div>
    </section>
  );
}

/**
 * The log entry tab, "New log entry" (`/e/:id/log-entry`, design §2.5): where the owner pastes or types a log entry by
 * hand. One per engagement; its draft lives in the log entry store, so closing the tab (⌘W) keeps it and Discard
 * clears it. Save writes the entry, closes the tab and goes back to the tab that was active before.
 */
export function LogEntryTab() {
  const { id = "" } = useParams();
  const engagement = useEngagement(id).data;
  return engagement ? <LogEntryTabForm engagement={engagement} /> : null;
}
