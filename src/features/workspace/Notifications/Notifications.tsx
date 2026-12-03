import { Bell, Check, X, type Icon } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import { useCallback, useRef, type ReactNode } from "react";
import { cx } from "../../../lib/cx";
import { useNow } from "../../../lib/keys";
import { Button, IconButton, labelClass, useHeldTimeout } from "../../../ui/index";
import { relativeTime } from "../../engagements/format";
import { useCaptureNotice } from "../../terminal/useCaptureNotice";
import { bellLabel, unreadCount, useNotificationStore, type Notice } from "../useNotificationStore";
import "./Notifications.scss";

/** "Just now", "8m ago": when a notice came, as its row says it. */
export function noticeWhen(at: number, now: number): string {
  const text = relativeTime(at, now);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Notifications (design spec §1.5, cell 10): wraps the status bar, so the Bell in it and the popover's place above it
 * share one popover. The popover's open state lives in the notification store, since opening also marks everything
 * read and takes the toast away.
 */
export function NotificationsRoot({ children }: { children: ReactNode }) {
  const open = useNotificationStore((s) => s.open);
  const setOpen = useNotificationStore((s) => s.setOpen);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {children}
    </Popover.Root>
  );
}

/**
 * The Bell, the status bar's last cell: regular in --muted with nothing unread, filled in --accent while anything is,
 * and pressed while its popover is open. A click opens the popover; it never drops (§1.7).
 */
export function NotificationsBell() {
  const unread = useNotificationStore(unreadCount);
  return (
    <Popover.Trigger asChild>
      <IconButton
        icon={Bell}
        weight={unread > 0 ? "fill" : "regular"}
        label="Notifications"
        aria-label={bellLabel(unread)}
        className={cx("notifications-bell", unread > 0 && "notifications-bell--unread")}
      />
    </Popover.Trigger>
  );
}

/**
 * What sits above the Bell, 8px over the status bar at the frame's right (§1.5, cell 10): the newest notice's toast,
 * and the popover, which opens at the toast's place with their right edges aligned. Neither covers the terminal's
 * newest lines at the left, and neither resizes a session.
 */
export function NotificationsLayer() {
  const notices = useNotificationStore((s) => s.notices);
  const toast = useNotificationStore((s) => s.toast);
  const open = useNotificationStore((s) => s.open);
  const toasting = open ? undefined : notices.find((n) => n.id === toast);
  // Where focus was when the popover opened, to go back to on Esc or Close; a click outside keeps its own.
  const returnTo = useRef<HTMLElement | null>(null);
  const clickedOutside = useRef(false);
  const content = useRef<HTMLDivElement>(null);

  return (
    <>
      <Popover.Anchor className="notifications__place" />
      {toasting && <NoticeToast key={toasting.id} notice={toasting} />}
      <Popover.Portal>
        <Popover.Content
          ref={content}
          side="top"
          align="end"
          sideOffset={0}
          avoidCollisions={false}
          aria-label="Notifications"
          tabIndex={-1}
          className="notifications"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            clickedOutside.current = false;
            content.current?.focus();
          }}
          onInteractOutside={() => {
            clickedOutside.current = true;
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!clickedOutside.current && returnTo.current?.isConnected) returnTo.current.focus();
            returnTo.current = null;
          }}
        >
          <div className="notifications__head">
            <span className={labelClass}>Notifications</span>
            <Popover.Close asChild>
              <IconButton icon={X} label="Close notifications" />
            </Popover.Close>
          </div>
          {notices.length > 0 && (
            <ul className="notifications__list">
              {notices.map((n) => (
                <NoticeRow key={n.id} notice={n} onActed={() => content.current?.focus()} />
              ))}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </>
  );
}

/** What a notice shows: its icon and that icon's tone, its text, and its actions. */
interface NoticeView {
  icon: Icon;
  tone: "accent" | "muted";
  text: string;
  /** Its Undo, while the entry can still be undone. */
  undo: { busy: boolean; run: () => Promise<boolean> } | null;
}

function useNoticeView(notice: Notice): NoticeView {
  const capture = useCaptureNotice(notice.event);
  return {
    icon: Check,
    tone: "accent",
    text: capture.text,
    undo: capture.canUndo ? { busy: capture.undoing, run: capture.undo } : null,
  };
}

/**
 * The newest notice's toast (§1.5, cell 10): icon, text, Undo, then X "Dismiss". It shows for 5s, held while hovered
 * or focused, then goes into Notifications unread; Undo or Dismiss marks it read. A click on it never takes focus from
 * where it is (the terminal keeps its keys); reached with Tab, focus goes back where it came from when it closes.
 */
function NoticeToast({ notice }: { notice: Notice }) {
  const view = useNoticeView(notice);
  const endToast = useNotificationStore((s) => s.endToast);
  const settle = useNotificationStore((s) => s.settle);
  const timeout = useCallback(() => endToast(notice.id), [endToast, notice.id]);
  const hold = useHeldTimeout(timeout, notice.id);
  const root = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);

  const close = () => {
    const back = root.current?.contains(document.activeElement) ? cameFrom.current : null;
    settle(notice.id);
    if (back?.isConnected) back.focus();
  };

  return (
    <div
      ref={root}
      role="status"
      className="notice-toast"
      {...hold}
      onFocus={(e) => {
        hold.onFocus();
        if (e.relatedTarget instanceof HTMLElement && !root.current?.contains(e.relatedTarget)) cameFrom.current = e.relatedTarget;
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <view.icon size={16} className={`notice-toast__icon notice-toast__icon--${view.tone}`} aria-hidden />
      <span className="notice-toast__text" title={view.text}>
        {view.text}
      </span>
      {view.undo && (
        <Button variant="ghost" size="sm" disabled={view.undo.busy} onClick={() => void view.undo?.run().then((done) => done && close())}>
          Undo
        </Button>
      )}
      <IconButton icon={X} label="Dismiss" onClick={close} />
    </div>
  );
}

/**
 * One of the three most recent, in the open popover: icon (1px lower, to sit on the text's first line), the text over
 * when it came, then its actions. Rows have no Dismiss.
 */
function NoticeRow({ notice, onActed }: { notice: Notice; onActed: () => void }) {
  const view = useNoticeView(notice);
  const now = useNow();
  return (
    <li className="notice-row">
      <view.icon size={16} className={`notice-row__icon notice-row__icon--${view.tone}`} aria-hidden />
      <span className="notice-row__body">
        <span className="notice-row__text" title={view.text}>
          {view.text}
        </span>
        <span className="notice-row__when">{noticeWhen(notice.at, now)}</span>
      </span>
      {view.undo && (
        <Button variant="ghost" size="sm" disabled={view.undo.busy} onClick={() => void view.undo?.run().then((done) => done && onActed())}>
          Undo
        </Button>
      )}
    </li>
  );
}
