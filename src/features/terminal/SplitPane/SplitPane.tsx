import { X } from "@phosphor-icons/react";
import { useEffect, useReducer, type ReactNode, type Ref, type RefObject } from "react";
import { maxSplitWidth, sessionLabel, sessionTitle, SPLIT_WIDTH, SPLIT_WIDTH_STEP } from "../../../engines/terminal/panel";
import { SHORTCUTS } from "../../../lib/shortcuts";
import { IconButton } from "../../../ui/index";
import type { SessionInfo } from "../../../types/terminal";
import { ResizeEdge } from "../ResizeEdge/ResizeEdge";
import { TerminalView, type TerminalHandle } from "../TerminalView/TerminalView";
import { SPLIT_PANE_ID, useTerminalPanelStore } from "../useTerminalPanelStore";
import "./SplitPane.scss";

/** The room's width, kept current as it changes; 0 until it is laid out. */
function useWidthOf(room: RefObject<HTMLElement | null>): number {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const el = room.current;
    if (!el) return;
    const observer = new ResizeObserver(redraw);
    observer.observe(el);
    return () => observer.disconnect();
  }, [room]);
  // Read on every draw, so a width set in the store and a window resize both show at once.
  return room.current?.clientWidth ?? 0;
}

/**
 * The terminal panel's split pane (design spec §2.3): a second pane on the right showing a session other than the main
 * pane's, under a 32px header with the session's name and Close pane (⌘⇧W). Closing it leaves the session running in
 * its tab. Its width is the owner's, dragged by its left edge; the panel's grid takes room from it first.
 */
export function SplitPane({
  engagementId,
  session,
  width,
  room,
  viewRef,
  notice,
}: {
  engagementId: string;
  session: SessionInfo;
  width: number;
  room: RefObject<HTMLElement | null>;
  viewRef: Ref<TerminalHandle>;
  /** Under the output: the mismatch notice, while this pane is the active one (RAV-195). */
  notice?: ReactNode;
}) {
  const label = sessionLabel(session);
  // The widest the pane may be, the main pane keeping its 480, and what it shows: no wider than that. A body not laid
  // out yet sets no ceiling.
  const roomWidth = useWidthOf(room);
  const max = roomWidth > 0 ? maxSplitWidth(roomWidth) : Math.max(width, SPLIT_WIDTH.min);
  const shown = Math.min(width, max);
  return (
    <div
      id={SPLIT_PANE_ID}
      role="region"
      aria-label={`Split pane: ${label}`}
      className="split-pane"
      onFocus={() => useTerminalPanelStore.getState().setFocused(engagementId, "split")}
    >
      {/* The left edge: drag it, or ← and → while it has focus, to set the pane's width. */}
      <ResizeEdge
        edge="left"
        label="Resize split pane"
        value={shown}
        min={SPLIT_WIDTH.min}
        max={max}
        step={SPLIT_WIDTH_STEP}
        onResize={(to) => useTerminalPanelStore.getState().setSplitWidth(to, roomWidth || undefined)}
        className="split-pane__edge"
      />
      <div className="split-pane__header">
        <span className="split-pane__name" title={sessionTitle(session)}>
          {label}
        </span>
        <IconButton
          icon={X}
          label="Close pane"
          shortcut={SHORTCUTS.closeSplitPane}
          onClick={() => useTerminalPanelStore.getState().closeSplit(engagementId)}
        />
      </div>
      <div className="split-pane__body">
        <TerminalView key={session.id} ref={viewRef} sessionId={session.id} className="split-pane__view" />
        {notice && <div className="split-pane__mismatch">{notice}</div>}
      </div>
    </div>
  );
}
