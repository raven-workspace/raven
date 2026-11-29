import { ArrowsIn, ArrowsOut, Camera, Plus, SquareSplitHorizontal, Terminal, X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { PANEL_HEIGHT, PANEL_HEIGHT_STEP, sessionLabel } from "../../../engines/terminal/panel";
import { isDialogOpen, useKeydown } from "../../../lib/keys";
import { reportError } from "../../../lib/lockSignal";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { Collapse, IconButton, Toggle } from "../../../ui/index";
import { TabMarker } from "../../../ui/TabMarker";
import { setCaptureOn } from "../../capture/terminalCapture";
import { useEngagement } from "../../engagements/queries";
import { useTargetStore } from "../../workspace/useTargetStore";
import { TerminalView, type TerminalHandle } from "../TerminalView/TerminalView";
import { TERMINAL_PANEL_ID, useEngagementSessions, useTerminalPanelStore } from "../useTerminalPanelStore";
import "./TerminalPanel.scss";

export const MAIN_PANE_ID = "terminal-main-pane";
export const terminalTabId = (sessionId: string) => `terminal-tab-${sessionId.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** The marker follows the whole tab (label and close button), not only the tab role inside it. */
const FOLLOW = { selected: '.terminal-panel__tab[data-selected="true"]', items: ".terminal-panel__tab", attributes: ["data-selected"] };

/** Where focus goes when the panel hides with focus inside it and what had focus before is gone: the editor tab. */
const EDITOR_TAB = '[role="tablist"][aria-label="Open editors"] [role="tab"][aria-selected="true"]';

const openTerminal = (engagementId: string) =>
  useTerminalPanelStore.getState().open(engagementId, useTargetStore.getState().byEngagement[engagementId] ?? null);

/**
 * The panel's keys (design spec §3.1, §3.2), from anywhere in the engagement but a dialog. ^` from the page shows the
 * panel and focuses its pane; from the pane it hides the panel and gives focus back. ^⇧` opens a session pinned to the
 * Target, and ^⇧M maximizes the panel over the editor and restores it. ⌘⇧C turns Capture to engagement on and off,
 * shown or hidden. ^`, ^⇧` and ⌘⇧C reach Raven from inside the pane too (TerminalView lets them through); ^⇧M, like
 * every other key without ⌘, goes to the shell there.
 */
function usePanelKeys(engagementId: string, panelRef: React.RefObject<HTMLElement | null>, toggleCapture: () => void) {
  useKeydown((e) => {
    if (e.defaultPrevented || isDialogOpen()) return;
    const panel = useTerminalPanelStore.getState();
    if (matches(SHORTCUTS.toggleTerminal, e)) {
      e.preventDefault();
      const inside = panelRef.current?.contains(document.activeElement) ?? false;
      if (!panel.shown) panel.show();
      else if (inside) panel.hide();
      else panel.requestFocus();
    } else if (matches(SHORTCUTS.newTerminal, e)) {
      e.preventDefault();
      void openTerminal(engagementId);
    } else if (matches(SHORTCUTS.maximizeTerminal, e)) {
      e.preventDefault();
      if (!panel.shown) panel.show();
      panel.toggleMaximized();
    } else if (matches(SHORTCUTS.captureToEngagement, e)) {
      e.preventDefault();
      toggleCapture();
    }
  });
}

/**
 * The panel's top edge: drag it, or use ↑ and ↓ while it has focus, to set the panel's height between 200 and 520.
 */
function ResizeEdge({ height }: { height: number }) {
  const drag = useRef<{ y: number; height: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, height };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    // Up makes the panel taller: its top edge rises.
    useTerminalPanelStore.getState().setHeight(drag.current.height + drag.current.y - e.clientY);
  };
  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowUp: PANEL_HEIGHT_STEP, ArrowDown: -PANEL_HEIGHT_STEP }[e.key];
    const to = e.key === "Home" ? PANEL_HEIGHT.min : e.key === "End" ? PANEL_HEIGHT.max : step === undefined ? null : height + step;
    if (to === null) return;
    e.preventDefault();
    useTerminalPanelStore.getState().setHeight(to);
  };
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize terminal"
      aria-valuemin={PANEL_HEIGHT.min}
      aria-valuemax={PANEL_HEIGHT.max}
      aria-valuenow={height}
      tabIndex={0}
      className="terminal-panel__edge"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
    />
  );
}

/**
 * The terminal panel (design spec §2.3): the docked area under the editor that shows the engagement's sessions, one
 * terminal tab each, the selected one in the main pane. It shows only the engagement in view's sessions, and nothing
 * here ends one but a tab's close button: hiding the panel, switching tabs, pages or engagements leaves every shell
 * running in Rust, and the pane reattaches when it comes back.
 *
 * Shown with no session yet, it opens one pinned to the Target, as a terminal panel does. Showing focuses the pane;
 * hiding with focus inside gives focus back to what had it before the pane. Capture to engagement shows and changes
 * the engagement's own setting. Screenshot and Split wait for v2 and the split pane issue (RAV-87): each is in place,
 * disabled.
 */
export function TerminalPanel({ engagementId }: { engagementId: string }) {
  const shown = useTerminalPanelStore((s) => s.shown);
  const height = useTerminalPanelStore((s) => s.height);
  const maximized = useTerminalPanelStore((s) => s.maximized);
  const focusRequest = useTerminalPanelStore((s) => s.focusRequest);
  const { sessions, selected, loaded, error } = useEngagementSessions(engagementId);
  const qc = useQueryClient();
  const engagement = useEngagement(engagementId).data;
  // Capture to engagement (design spec §2.3): turned over from the engagement's own setting; nothing until it loads.
  const toggleCapture = () => {
    if (engagement) setCaptureOn(qc, engagementId, !engagement.captureOn).catch(reportError);
  };
  const panelRef = useRef<HTMLElement>(null);
  const viewRef = useRef<TerminalHandle>(null);
  // What had focus before it moved into the panel, to give it back when the panel hides.
  const returnTo = useRef<HTMLElement | null>(null);

  const returnFocus = useTerminalPanelStore((s) => s.returnFocus);
  usePanelKeys(engagementId, panelRef, toggleCapture);

  // Hidden with focus inside (^`, Hide, the rail, the last tab closing): focus goes back to what had it before the
  // pane, or else the editor tab in view. After the commit that hid the panel, so a maximized panel's editor is back in
  // view to take it.
  useLayoutEffect(() => {
    if (shown || !returnFocus) return;
    const back = returnTo.current?.isConnected && !panelRef.current?.contains(returnTo.current) ? returnTo.current : null;
    (back ?? document.querySelector<HTMLElement>(EDITOR_TAB))?.focus();
    returnTo.current = null;
    useTerminalPanelStore.setState({ returnFocus: false });
  }, [shown, returnFocus]);

  // The engagement's sessions come from Rust, which kept them through reloads, locks and engagement switches. Read
  // once the panel shows: hidden, it needs none.
  useEffect(() => {
    if (shown) void useTerminalPanelStore.getState().load(engagementId);
  }, [shown, engagementId]);

  // Shown with none open, the panel opens one. Closing the last one hides it, so this never reopens what was closed.
  const empty = loaded && sessions.length === 0 && !error;
  useEffect(() => {
    if (shown && empty) void openTerminal(engagementId);
  }, [shown, empty, engagementId]);

  // Focus the pane when asked (showing the panel, ^` from the page, a new session), once it is there.
  const focusedFor = useRef(0);
  useEffect(() => {
    if (!shown || focusRequest === focusedFor.current || !selected) return;
    focusedFor.current = focusRequest;
    if (!panelRef.current?.contains(document.activeElement) && document.activeElement instanceof HTMLElement) {
      returnTo.current = document.activeElement;
    }
    viewRef.current?.focus();
  }, [shown, focusRequest, selected]);

  const onFocus = (e: React.FocusEvent<HTMLElement>) => {
    const from = e.relatedTarget;
    if (from instanceof HTMLElement && !e.currentTarget.contains(from)) returnTo.current = from;
  };

  // Arrows move between tabs and show each (the tabs pattern with automatic activation); Home and End go to the ends.
  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !(e.target as HTMLElement).matches('[role="tab"]')) return;
    const at = sessions.findIndex((s) => s.id === selected);
    const to =
      e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? sessions.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = sessions[Math.max(0, Math.min(sessions.length - 1, to))];
    if (!next) return;
    useTerminalPanelStore.getState().select(engagementId, next.id);
    requestAnimationFrame(() => document.getElementById(terminalTabId(next.id))?.focus());
  };

  const close = (sessionId: string) => void useTerminalPanelStore.getState().close(engagementId, sessionId);

  const current = sessions.find((s) => s.id === selected) ?? null;

  return (
    <Collapse open={shown} fadeClose className="terminal-panel__collapse">
      <section
        ref={panelRef}
        id={TERMINAL_PANEL_ID}
        aria-label="Terminal"
        data-maximized={maximized ? "true" : "false"}
        className="terminal-panel"
        style={{ "--terminal-h": `${height}px` } as CSSProperties}
        onFocus={onFocus}
      >
        {!maximized && <ResizeEdge height={height} />}
        <div className="terminal-panel__header">
          <div role="tablist" aria-label="Terminals" className="terminal-panel__tabs" onKeyDown={onTabKeyDown}>
            <TabMarker className="terminal-panel__marker" follow={FOLLOW} />
            {sessions.map((s) => {
              const on = s.id === selected;
              const label = sessionLabel(s);
              return (
                <div key={s.id} data-selected={on ? "true" : "false"} className="terminal-panel__tab">
                  <button
                    type="button"
                    role="tab"
                    id={terminalTabId(s.id)}
                    aria-selected={on}
                    aria-controls={MAIN_PANE_ID}
                    tabIndex={on ? 0 : -1}
                    title={label}
                    onClick={() => on || useTerminalPanelStore.getState().select(engagementId, s.id)}
                    className="terminal-panel__label"
                  >
                    <Terminal size={16} aria-hidden />
                    <span className="terminal-panel__name">{label}</span>
                  </button>
                  {/* Out of the Tab order, as the editor tabs' close buttons are, so the list is one stop. */}
                  <IconButton icon={X} label={`Close ${label}`} tabIndex={-1} onClick={() => close(s.id)} />
                </div>
              );
            })}
            <IconButton
              icon={Plus}
              label="New terminal"
              shortcut={SHORTCUTS.newTerminal}
              className="terminal-panel__new"
              onClick={() => void openTerminal(engagementId)}
            />
          </div>
          <div className="terminal-panel__actions">
            <Toggle
              on={engagement?.captureOn ?? false}
              onChange={toggleCapture}
              disabled={!engagement}
              keys={SHORTCUTS.captureToEngagement}
            >
              Capture to engagement
            </Toggle>
            <IconButton icon={Camera} label="Screenshot pane" shortcut={SHORTCUTS.screenshotPane} disabled />
            <IconButton icon={SquareSplitHorizontal} label="Split pane" disabled />
            <IconButton
              icon={maximized ? ArrowsIn : ArrowsOut}
              label={maximized ? "Restore terminal" : "Maximize terminal"}
              shortcut={SHORTCUTS.maximizeTerminal}
              onClick={() => useTerminalPanelStore.getState().toggleMaximized()}
            />
            <IconButton icon={X} label="Hide terminal" shortcut={SHORTCUTS.toggleTerminal} onClick={() => useTerminalPanelStore.getState().hide()} />
          </div>
        </div>
        <div
          id={MAIN_PANE_ID}
          role="tabpanel"
          aria-labelledby={current ? terminalTabId(current.id) : undefined}
          aria-label={current ? undefined : "Terminal"}
          className="terminal-panel__pane"
        >
          {current && <TerminalView key={current.id} ref={viewRef} sessionId={current.id} className="terminal-panel__view" />}
          {error && (
            <p role="alert" className="terminal-panel__error">
              {error}
            </p>
          )}
        </div>
      </section>
    </Collapse>
  );
}
