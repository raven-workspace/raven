import { useEffect, useLayoutEffect, useRef } from "react";
import { Outlet, useLocation, useMatch, useNavigate } from "react-router";
import { boardRoute, hostOfRoute, pathOf } from "../../../engines/tabs";
import { cx } from "../../../lib/cx";
import { isDialogOpen, useKeydown } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { HostDialog } from "../../hosts/HostDialog/HostDialog";
import { TerminalEngagementContext } from "../../terminal/sendToTerminal";
import { TerminalPanel } from "../../terminal/TerminalPanel/TerminalPanel";
import { useTerminalPanelStore } from "../../terminal/useTerminalPanelStore";
import { ChromeBar } from "../ChromeBar/ChromeBar";
import { EDITOR_PANEL_ID, EditorTabs } from "../EditorTabs/EditorTabs";
import { Explorer } from "../Explorer/Explorer";
import { Rail } from "../Rail/Rail";
import { StatusBar } from "../StatusBar/StatusBar";
import { useDrawerTabs } from "../useDrawerTabs";
import { useEditorTabsStore } from "../useEditorTabsStore";
import { useExplorerStore } from "../useExplorerStore";
import { useRoute } from "../useRoute";
import { useTargetStore } from "../useTargetStore";
import "./WorkspaceShell.scss";

/**
 * Keeps the editor tabs on the route (design §2.1): every route in view is the active tab, opening one if its page has
 * none. Coming into an engagement restores its tabs; arriving at its home (the board's route, as the Dashboard and the
 * Engagement picker do) shows the tab that was in view when it was left. A deep link keeps its own page.
 */
function useTabRouting(engagementId: string | undefined) {
  const navigate = useNavigate();
  const route = useRoute();
  const entered = useRef<string | null>(null);
  // Before paint, so a restored tab replaces the board without the board showing first.
  useLayoutEffect(() => {
    if (!engagementId) {
      entered.current = null;
      return;
    }
    const tabs = useEditorTabsStore.getState();
    if (entered.current !== engagementId) {
      entered.current = engagementId;
      const active = tabs.restore(engagementId);
      const home = pathOf(route).replace(/\/+$/, "") === boardRoute(engagementId) && route === pathOf(route);
      if (home && active && active !== route) {
        void navigate(active, { replace: true });
        return;
      }
    }
    tabs.visit(engagementId, route);
  }, [engagementId, route, navigate]);
}

/**
 * The window grid around an engagement (design §1.1): the rail beside the frame, and in the frame the Explorer, the
 * editor area (editor tabs over the page) and the terminal panel under it, over the status bar. Hidden, the panel's
 * row takes no height; maximized, the panel fills the editor area and the editor tabs and page stay mounted under it,
 * out of view.
 *
 * ⌘B toggles the Explorer (closed, the editor takes its 264px back) and ⌘N adds a host, open or closed. Both are
 * chords, so `isFreeKey` (which refuses modifiers) does not apply; a dialog, or an editor that took the key (the
 * report's ⌘B bold), still wins.
 */
function EngagementFrame({ engagementId }: { engagementId: string }) {
  const explorerOpen = useExplorerStore((s) => s.open);
  const addingHost = useExplorerStore((s) => s.addingHost);
  const terminalMax = useTerminalPanelStore((s) => s.shown && s.maximized);
  useKeydown((e) => {
    if (e.defaultPrevented || isDialogOpen()) return;
    const explorer = useExplorerStore.getState();
    if (matches(SHORTCUTS.toggleSidebar, e)) {
      e.preventDefault();
      explorer.toggle();
    } else if (matches(SHORTCUTS.addHost, e)) {
      e.preventDefault();
      explorer.setAddingHost(true);
    }
  });
  return (
    <TerminalEngagementContext value={engagementId}>
      <div className="workspace-shell__workspace">
        <div data-slot="rail" className="workspace-shell__rail">
          <Rail engagementId={engagementId} />
        </div>
        <div className="workspace-shell__frame">
          <div className={cx("workspace-shell__frame-body", !explorerOpen && "workspace-shell__frame-body--no-explorer")}>
            {explorerOpen && (
              <div data-slot="explorer" className="workspace-shell__explorer">
                <Explorer engagementId={engagementId} />
              </div>
            )}
            <div className={cx("workspace-shell__work", terminalMax && "workspace-shell__work--terminal-max")}>
              <div data-slot="editor-tabs" className="workspace-shell__tabs">
                <EditorTabs engagementId={engagementId} />
              </div>
              <div id={EDITOR_PANEL_ID} role="tabpanel" className="workspace-shell__editor">
                <Outlet />
              </div>
              <div data-slot="terminal" className="workspace-shell__terminal">
                <TerminalPanel engagementId={engagementId} />
              </div>
            </div>
          </div>
          <div data-slot="status-bar" className="workspace-shell__status">
            <StatusBar engagementId={engagementId} />
          </div>
        </div>
        <HostDialog open={addingHost} onOpenChange={(open) => useExplorerStore.getState().setAddingHost(open)} engagementId={engagementId} />
      </div>
    </TerminalEngagementContext>
  );
}

/**
 * The workspace shell (`npm run tauri:overhaul`, src/lib/shell.ts): the chrome bar over the page. Inside an engagement
 * the page sits in the frame, under its editor tab; outside one (the Dashboard, Settings, the full-page Arsenal, Manual
 * and Payloads) it fills the window under the chrome bar, with no rail, Explorer or terminal (docs/specs/terminal.md
 * §8). There are no drawers: what opened one opens its tab or full page (useDrawerTabs).
 */
export function WorkspaceShell() {
  const engagementId = useMatch("/e/:id/*")?.params.id;
  const { pathname } = useLocation();
  const hostId = engagementId ? hostOfRoute(engagementId, pathname) : null;
  useTabRouting(engagementId);
  useDrawerTabs();

  // Target follows the page in view (a host's page or its notes), however it came into view: the Explorer, the Target
  // picker, a tab, ⌘K or a link. A page with no host keeps the last one.
  useEffect(() => {
    if (engagementId && hostId) useTargetStore.getState().pick(engagementId, hostId);
  }, [engagementId, hostId]);

  return (
    <div className={engagementId ? "workspace-shell workspace-shell--engagement" : "workspace-shell"}>
      <ChromeBar />
      {engagementId ? (
        <EngagementFrame engagementId={engagementId} />
      ) : (
        <div className="workspace-shell__page">
          <Outlet />
        </div>
      )}
    </div>
  );
}
