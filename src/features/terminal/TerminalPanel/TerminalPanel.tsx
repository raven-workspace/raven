import { ArrowsIn, ArrowsOut, Camera, CaretUp, Circle, Minus, Plus, Terminal, X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  activeSession,
  PANEL_HEADER_HEIGHT,
  PANEL_HEIGHT,
  PANEL_HEIGHT_STEP,
  pinMismatch,
  sessionLabel,
  sessionTitle,
} from "../../../engines/terminal/panel";
import { hostLabel, shortHostLabel } from "../../../lib/hostName";
import { isDialogOpen, useKeydown } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { Button, Collapse, IconButton, Toggle, useSurfaceShortcuts, type Hint } from "../../../ui/index";
import { TabMarker } from "../../../ui/TabMarker";
import { setCaptureOn } from "../../capture/terminalCapture";
import { useEngagementToggle } from "../../engagements/useEngagementToggle";
import { useHosts } from "../../hosts/queries";
import { useTargetStore } from "../../workspace/useTargetStore";
import { ResizeEdge } from "../ResizeEdge/ResizeEdge";
import { SplitMenu } from "../SplitMenu/SplitMenu";
import { SplitPane } from "../SplitPane/SplitPane";
import { screenshotPane } from "../screenshotPane";
import { TerminalView, type TerminalHandle } from "../TerminalView/TerminalView";
import { SPLIT_PANE_ID, TERMINAL_PANEL_ID, useEngagementSessions, useTerminalPanelStore } from "../useTerminalPanelStore";
import "./TerminalPanel.scss";

export const MAIN_PANE_ID = "terminal-main-pane";
export const terminalTabId = (sessionId: string) => `terminal-tab-${sessionId.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** The marker follows the whole tab (label and close button), not only the tab role inside it. */
const FOLLOW = { selected: '.terminal-panel__tab[data-selected="true"]', items: ".terminal-panel__tab", attributes: ["data-selected"] };

/** Where focus goes when the panel hides with focus inside it and what had focus before is gone: the editor tab. */
const EDITOR_TAB = '[role="tablist"][aria-label="Open editors"] [role="tab"][aria-selected="true"]';

const targetOf = (engagementId: string) => useTargetStore.getState().byEngagement[engagementId] ?? null;
const openTerminal = (engagementId: string) => useTerminalPanelStore.getState().open(engagementId, targetOf(engagementId));

/**
 * The panel's keys, listed as the Shortcuts popover's Terminal group, in a column of its own, while the panel shows
 * (design §6.6). ⌃` can only hide it from here: the panel is on screen whenever the group is.
 */
const TERMINAL_HINTS: Hint[] = [
  { keys: SHORTCUTS.toggleTerminal, label: "hide terminal", priority: 1 },
  { keys: SHORTCUTS.newTerminal, label: "new terminal", priority: 1 },
  { keys: SHORTCUTS.maximizeTerminal, label: "maximize terminal", priority: 1 },
  { keys: SHORTCUTS.sessionCapture, label: "Session Capture", priority: 1 },
  { keys: SHORTCUTS.screenshotPane, label: "screenshot pane", priority: 1 },
  { keys: SHORTCUTS.closeSplitPane, label: "close split pane", priority: 1 },
];

/**
 * The panel's keys (design spec §3.1, §3.2), from anywhere in the engagement but a dialog. ^` from the page shows the
 * panel and focuses its pane; from the pane it hides the panel and gives focus back. ^⇧` opens a session pinned to the
 * Target, and ^⇧M maximizes the panel over the editor and restores it. ⌘⇧C turns Session Capture on and off,
 * shown or hidden, ⌘⇧S screenshots the focused pane while the panel shows (from anywhere but the report editor), and
 * ⌘⇧W closes the split pane while there is one. All six reach Raven from inside a pane too: TerminalView lets ^`, ^⇧`
 * and ^⇧M through though they have no ⌘ (design spec §3.2, RAV-134), and ⌘⇧C, ⌘⇧S and ⌘⇧W as Raven's chords.
 */
function usePanelKeys(
  engagementId: string,
  panelRef: React.RefObject<HTMLElement | null>,
  toggleCapture: () => void,
  screenshot: () => void,
) {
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
    } else if (matches(SHORTCUTS.sessionCapture, e)) {
      e.preventDefault();
      toggleCapture();
    } else if (matches(SHORTCUTS.screenshotPane, e) && panel.shown) {
      // Never from the report editor, where ⌘⇧S is strikethrough: `matches` holds it to its focus scope (RAV-147).
      e.preventDefault();
      // One shot per press, as macOS's ⌘⇧3 and ⌘⇧4 take: a held key's repeats save nothing.
      if (!e.repeat) screenshot();
    } else if (matches(SHORTCUTS.closeSplitPane, e) && panel.shown && panel.byEngagement[engagementId]?.split) {
      e.preventDefault();
      panel.closeSplit(engagementId);
    }
  });
}

/**
 * The terminal panel (design spec §2.3): the docked area under the editor that shows the engagement's sessions, one
 * terminal tab each, the selected one the active pane's. It shows only the engagement in view's sessions, and nothing
 * here ends one but a tab's close button: hiding the panel, switching tabs, pages or engagements leaves every shell
 * running in Rust, and the pane reattaches when it comes back.
 *
 * Shown with no session yet, it opens one pinned to the Target, as a terminal panel does. Showing focuses the pane;
 * hiding with focus inside gives focus back to what had it before the pane. Session Capture shows and changes the
 * engagement's own setting; Clear terminal history on lock lives in Settings › Security (§6.2). Split pane shows another session beside the main pane (`SplitPane`); the pane that
 * last had focus is the store's `focused`, which ^` focuses and Screenshot and Send to terminal act on. Screenshot
 * (the Camera, or ⌘⇧S) saves that pane as a screenshot log entry on the Target host (`screenshotPane`).
 *
 * Minimize (design spec §2.3, Minimized) collapses the panel to its header, per engagement: the tabs and actions stay,
 * the panes go (their sessions run on, as when hidden), and the editor takes the height. Restore, a click on any
 * terminal tab, or dragging the top edge up brings it back to the height it had. Anything that focuses a pane restores
 * it first, since a pane can't take keystrokes out of view.
 */
export function TerminalPanel({ engagementId }: { engagementId: string }) {
  const shown = useTerminalPanelStore((s) => s.shown);
  const height = useTerminalPanelStore((s) => s.height);
  const maximized = useTerminalPanelStore((s) => s.maximized);
  // Maximized wins while it lasts; leaving full goes back to minimized.
  const minimized = useTerminalPanelStore((s) => !s.maximized && s.minimized[engagementId] === true);
  const focusRequest = useTerminalPanelStore((s) => s.focusRequest);
  const splitWidth = useTerminalPanelStore((s) => s.splitWidth);
  const { sessions, selected, split, focused, loaded, error } = useEngagementSessions(engagementId);
  const capture = useEngagementToggle(engagementId, "captureOn", setCaptureOn);
  const toggleCapture = capture.toggle;
  const panelRef = useRef<HTMLElement>(null);
  const viewRef = useRef<TerminalHandle>(null);
  const splitViewRef = useRef<TerminalHandle>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // What had focus before it moved into the panel, to give it back when the panel hides.
  const returnTo = useRef<HTMLElement | null>(null);

  const qc = useQueryClient();
  const hosts = useHosts(engagementId, shown).data;
  // The focused pane, as it looks now, saved on the Target host. Nothing while no session is drawn.
  const screenshot = () => {
    const { split: splitId, focused: which } = useTerminalPanelStore.getState().byEngagement[engagementId] ?? {};
    const pane = (which === "split" && splitId ? splitViewRef : viewRef).current;
    if (!pane) return;
    const id = targetOf(engagementId);
    const target = id ? { id, host: hosts?.find((h) => h.id === id) ?? null } : null;
    void screenshotPane(qc, engagementId, pane.screenshot(), target);
  };

  const returnFocus = useTerminalPanelStore((s) => s.returnFocus);
  usePanelKeys(engagementId, panelRef, toggleCapture, screenshot);
  useSurfaceShortcuts("Terminal", TERMINAL_HINTS, shown, "own");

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

  // Focus the focused pane when asked (showing the panel, ^` from the page, a new session, a split), once it is there.
  // A request made while minimized restores the panel first; the pane mounts, and this runs again to focus it. Only a
  // request made since the panel mounted, and not yet served, restores it.
  const focusedFor = useRef(0);
  const restoredFor = useRef(focusRequest);
  useEffect(() => {
    if (!shown || focusRequest === focusedFor.current) return;
    if (minimized) {
      if (focusRequest === restoredFor.current) return;
      restoredFor.current = focusRequest;
      useTerminalPanelStore.getState().restore(engagementId);
      return;
    }
    restoredFor.current = focusRequest;
    if (!selected) return;
    focusedFor.current = focusRequest;
    if (!panelRef.current?.contains(document.activeElement) && document.activeElement instanceof HTMLElement) {
      returnTo.current = document.activeElement;
    }
    (focused === "split" && split ? splitViewRef : viewRef).current?.focus();
  }, [shown, minimized, focusRequest, selected, split, focused, engagementId]);

  // Send to terminal (design spec §2.2): the text goes to the pane that shows its session, once that pane is there.
  // The store's `show` has already asked for that pane to be focused.
  const send = useTerminalPanelStore((s) => s.send);
  useEffect(() => {
    if (!send || send.engagementId !== engagementId || !shown || minimized) return;
    const pane = send.sessionId === selected ? viewRef : send.sessionId === split ? splitViewRef : null;
    // Its tab closed before it got here: the text has nowhere to go.
    if (!pane) return useTerminalPanelStore.getState().sent(send);
    if (!pane.current) return;
    pane.current.paste(send.text, { waitForShell: send.waitForShell });
    useTerminalPanelStore.getState().sent(send);
  }, [send, engagementId, shown, minimized, selected, split]);

  const onFocus = (e: React.FocusEvent<HTMLElement>) => {
    const from = e.relatedTarget;
    if (from instanceof HTMLElement && !e.currentTarget.contains(from)) returnTo.current = from;
  };

  // Only while minimized as shown: maximized masks the flag, and leaving full must still find it (RAV-219).
  const restore = () => {
    if (minimized) useTerminalPanelStore.getState().restore(engagementId);
  };

  // The selected tab is the active pane's session (the split pane's while it is active): selecting never swaps panes.
  const active = activeSession({ selected, split, focused });

  // Arrows move between tabs and show each (the tabs pattern with automatic activation); Home and End go to the ends.
  const onTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !(e.target as HTMLElement).matches('[role="tab"]')) return;
    const at = sessions.findIndex((s) => s.id === active);
    const to =
      e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? sessions.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = sessions[Math.max(0, Math.min(sessions.length - 1, to))];
    if (!next) return;
    useTerminalPanelStore.getState().select(engagementId, next.id);
    restore();
    requestAnimationFrame(() => document.getElementById(terminalTabId(next.id))?.focus());
  };

  const close = (sessionId: string) => void useTerminalPanelStore.getState().close(engagementId, sessionId);

  const current = sessions.find((s) => s.id === selected) ?? null;
  const splitSession = sessions.find((s) => s.id === split) ?? null;
  const target = useTargetStore((s) => s.byEngagement[engagementId] ?? null);
  // Named as the Target button names it: the short name, the full one in the tooltip (README, Owner overrides).
  const targetHost = hosts?.find((h) => h.id === target);
  const mismatch =
    current && targetHost && pinMismatch(current, target)
      ? {
          pinned: sessionLabel(current),
          pinnedFull: sessionTitle(current),
          target: shortHostLabel(targetHost),
          targetFull: hostLabel(targetHost),
        }
      : null;

  return (
    <Collapse open={shown} fadeClose className="terminal-panel__collapse">
      <section
        ref={panelRef}
        id={TERMINAL_PANEL_ID}
        aria-label="Terminal"
        data-maximized={maximized ? "true" : "false"}
        data-minimized={minimized ? "true" : "false"}
        className="terminal-panel"
        style={{ "--terminal-h": `${height}px` } as CSSProperties}
        onFocus={onFocus}
      >
        {!maximized && (
          // The top edge: drag it, or ↑ and ↓ while it has focus, to set the panel's height between 200 and 520.
          // Minimized, it sits on the header: moved up (a drag or ↑), it restores the panel at the height it had, and
          // a drag goes on from there.
          <ResizeEdge
            edge="top"
            label="Resize terminal"
            value={minimized ? PANEL_HEADER_HEIGHT : height}
            min={minimized ? PANEL_HEADER_HEIGHT : PANEL_HEIGHT.min}
            max={PANEL_HEIGHT.max}
            step={PANEL_HEIGHT_STEP}
            rebaseOn={minimized}
            onResize={(to) => {
              if (!minimized) return useTerminalPanelStore.getState().setHeight(to);
              if (to > PANEL_HEADER_HEIGHT) restore();
            }}
            className="terminal-panel__edge"
          />
        )}
        <div className="terminal-panel__header">
          <div role="tablist" aria-label="Terminals" className="terminal-panel__tabs" onKeyDown={onTabKeyDown}>
            <TabMarker className="terminal-panel__marker" follow={FOLLOW} />
            {sessions.map((s) => {
              const on = s.id === active;
              const label = sessionLabel(s);
              return (
                <div key={s.id} data-selected={on ? "true" : "false"} className="terminal-panel__tab">
                  <button
                    type="button"
                    role="tab"
                    id={terminalTabId(s.id)}
                    aria-selected={on}
                    aria-controls={s.id === split ? SPLIT_PANE_ID : MAIN_PANE_ID}
                    tabIndex={on ? 0 : -1}
                    title={sessionTitle(s)}
                    onClick={() => {
                      if (!on) useTerminalPanelStore.getState().select(engagementId, s.id);
                      restore();
                    }}
                    className="terminal-panel__label"
                  >
                    <Terminal size={16} aria-hidden />
                    <span className="terminal-panel__name">{label}</span>
                  </button>
                  {/* Shown on the selected tab and on hover only, as VS Code does (RAV-131); out of the Tab order, as the
                      editor tabs' close buttons are, so the list is one stop. */}
                  <IconButton
                    icon={X}
                    label={`Close ${label}`}
                    tabIndex={-1}
                    className="terminal-panel__close"
                    onClick={() => close(s.id)}
                  />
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
            {/* Small, so it clears the 36px header; its key is in the tooltip, not on the button (design spec §2.3). */}
            <Toggle
              on={capture.on ?? false}
              onChange={toggleCapture}
              disabled={capture.on === null}
              size="sm"
              shortcut={SHORTCUTS.sessionCapture}
              label="Session Capture"
            >
              <Circle size={12} weight={capture.on ? "fill" : "regular"} aria-hidden />
              Session Capture
            </Toggle>
            <IconButton
              icon={Camera}
              label="Screenshot pane"
              shortcut={SHORTCUTS.screenshotPane}
              disabled={!current || minimized}
              onClick={screenshot}
            />
            <SplitMenu
              sessions={sessions}
              selected={selected}
              split={split}
              onPick={(id) => void useTerminalPanelStore.getState().split(engagementId, id, targetOf(engagementId))}
            />
            <IconButton
              icon={minimized ? CaretUp : Minus}
              label={minimized ? "Restore terminal" : "Minimize terminal"}
              onClick={() => (minimized ? restore() : useTerminalPanelStore.getState().minimize(engagementId))}
            />
            <IconButton
              icon={maximized ? ArrowsIn : ArrowsOut}
              label={maximized ? "Restore terminal" : "Maximize terminal"}
              shortcut={SHORTCUTS.maximizeTerminal}
              onClick={() => useTerminalPanelStore.getState().toggleMaximized()}
            />
            <IconButton icon={X} label="Hide terminal" shortcut={SHORTCUTS.toggleTerminal} onClick={() => useTerminalPanelStore.getState().hide()} />
          </div>
        </div>
        {/* Minimized, the panes go; their sessions run on, and reattach when the panel is restored. */}
        {!minimized && (
          <div
            ref={bodyRef}
            data-split={splitSession ? "true" : "false"}
            className="terminal-panel__body"
            style={{ "--split-w": `${splitWidth}px` } as CSSProperties}
          >
            <div
              id={MAIN_PANE_ID}
              role="tabpanel"
              aria-labelledby={current ? terminalTabId(current.id) : undefined}
              aria-label={current ? undefined : "Terminal"}
              className="terminal-panel__pane"
              onFocus={() => useTerminalPanelStore.getState().setFocused(engagementId, "main")}
            >
              {current && <TerminalView key={current.id} ref={viewRef} sessionId={current.id} className="terminal-panel__view" />}
              {mismatch && (
                // The selected session's $RHOST isn't Target (RAV-138): Target has no session to select, or it changed
                // while this one stayed (a command still running). Its pin never changes; the action opens one for Target.
                <div className="terminal-panel__mismatch">
                  <p role="status" className="terminal-panel__mismatch-text">
                    Pinned to <span title={mismatch.pinnedFull}>{mismatch.pinned}</span> · Target is{" "}
                    <span title={mismatch.targetFull}>{mismatch.target}</span>
                  </p>
                  <Button size="sm" onClick={() => void openTerminal(engagementId)}>
                    New terminal for {mismatch.target}
                  </Button>
                </div>
              )}
              {error && (
                <p role="alert" className="terminal-panel__error">
                  {error}
                </p>
              )}
            </div>
            {splitSession && (
              <SplitPane engagementId={engagementId} session={splitSession} width={splitWidth} room={bodyRef} viewRef={splitViewRef} />
            )}
          </div>
        )}
      </section>
    </Collapse>
  );
}
