import { XIcon } from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./IconButton";
import "./TimedNotice.scss";

const CLOSE_MS = 5000;
const SIDEBAR = '[data-slot="sidebar-gap"]';

/** 16px right of the sidebar's current edge (0 with no sidebar); follows its expand and collapse. */
function useSidebarLeft(): number {
  const read = () => (document.querySelector(SIDEBAR)?.getBoundingClientRect().right ?? 0) + 16;
  const [left, setLeft] = useState(read);
  useEffect(() => {
    const el = document.querySelector(SIDEBAR);
    const update = () => setLeft(read());
    update();
    const ro = typeof ResizeObserver === "undefined" || !el ? null : new ResizeObserver(update);
    if (el) ro?.observe(el);
    el?.addEventListener("transitionend", update);
    return () => {
      ro?.disconnect();
      el?.removeEventListener("transitionend", update);
    };
  }, []);
  return left;
}

/**
 * Calls `onTimeout` 5s after it last started, unless the element given the returned handlers is hovered or holds
 * focus; leaving it starts the 5s again. `timerKey` restarts the timer when the notice's subject changes.
 */
export function useHeldTimeout(onTimeout: () => void, timerKey?: unknown) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const held = hover || focus;

  useEffect(() => {
    if (held) return;
    const t = setTimeout(onTimeout, CLOSE_MS);
    return () => clearTimeout(t);
  }, [timerKey, held, onTimeout]);

  return {
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
    onFocus: () => setFocus(true),
    onBlur: () => setFocus(false),
  };
}

/**
 * A bottom-left notice, portaled to the body and 16px clear of the sidebar, that closes itself after 5s; the timer waits while it is hovered or focused. Close sits top
 * right with the optional action (Undo) under it, beside the content rather than below it, so the notice stays short.
 * `timerKey` restarts the timer when the notice's subject changes.
 */
export function TimedNotice({
  children,
  onClose,
  closeLabel = "Close",
  action,
  timerKey,
}: {
  children: ReactNode;
  onClose(): void;
  closeLabel?: string;
  action?: ReactNode;
  timerKey?: unknown;
}) {
  const hold = useHeldTimeout(onClose, timerKey);
  const left = useSidebarLeft();

  return createPortal(
    <div
      role="status"
      {...hold}
      style={{ left }}
      className="timed-notice"
    >
      <div className={action ? "timed-notice__body timed-notice__body--beside-action" : "timed-notice__body"}>{children}</div>
      <IconButton icon={XIcon} label={closeLabel} onClick={onClose} className="timed-notice__close" />
      {action && <div className="timed-notice__action">{action}</div>}
    </div>,
    document.body,
  );
}
