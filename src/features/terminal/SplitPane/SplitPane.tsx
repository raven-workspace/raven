import { X } from "@phosphor-icons/react";
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type Ref, type RefObject } from "react";
import { sessionLabel, SPLIT_WIDTH, SPLIT_WIDTH_STEP } from "../../../engines/terminal/panel";
import { SHORTCUTS } from "../../../lib/shortcuts";
import { IconButton } from "../../../ui/index";
import type { SessionInfo } from "../../../types/terminal";
import { TerminalView, type TerminalHandle } from "../TerminalView/TerminalView";
import { SPLIT_PANE_ID, useTerminalPanelStore } from "../useTerminalPanelStore";
import "./SplitPane.scss";

/**
 * The split pane's left edge: drag it, or use ← and → while it has focus, to set the pane's width. Wider than leaves
 * the main pane its 480 it never goes; `room` is the panel body the two panes share.
 */
function SplitEdge({ width, room }: { width: number; room: RefObject<HTMLElement | null> }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  // A body not laid out yet (no width) sets no ceiling.
  const setWidth = (to: number) => useTerminalPanelStore.getState().setSplitWidth(to, room.current?.clientWidth || undefined);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // From the width it shows, which a narrow window may have made less than the one asked for.
    const shows = e.currentTarget.parentElement?.getBoundingClientRect().width ?? width;
    drag.current = { x: e.clientX, width: Math.round(shows) };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    // Left makes the pane wider: its left edge moves away from the panel's right edge.
    if (drag.current) setWidth(drag.current.width + drag.current.x - e.clientX);
  };
  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: SPLIT_WIDTH_STEP, ArrowRight: -SPLIT_WIDTH_STEP }[e.key];
    const to = e.key === "Home" ? SPLIT_WIDTH.min : e.key === "End" ? Number.POSITIVE_INFINITY : step === undefined ? null : width + step;
    if (to === null) return;
    e.preventDefault();
    setWidth(to === Number.POSITIVE_INFINITY ? room.current?.clientWidth || width : to);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize split pane"
      aria-valuemin={SPLIT_WIDTH.min}
      aria-valuenow={width}
      tabIndex={0}
      className="split-pane__edge"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
    />
  );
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
}: {
  engagementId: string;
  session: SessionInfo;
  width: number;
  room: RefObject<HTMLElement | null>;
  viewRef: Ref<TerminalHandle>;
}) {
  const label = sessionLabel(session);
  return (
    <div
      id={SPLIT_PANE_ID}
      role="region"
      aria-label={`Split pane: ${label}`}
      className="split-pane"
      onFocus={() => useTerminalPanelStore.getState().setFocused(engagementId, "split")}
    >
      <SplitEdge width={width} room={room} />
      <div className="split-pane__header">
        <span className="split-pane__name" title={label}>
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
      </div>
    </div>
  );
}
