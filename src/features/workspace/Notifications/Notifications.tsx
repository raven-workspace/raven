import { Bell, Camera, Check, WarningCircle, X, type Icon } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import { useCallback, useRef, type ReactNode } from "react";
import { cx } from "../../../lib/cx";
import { useNow } from "../../../lib/keys";
import { Button, IconButton, labelClass, useHeldTimeout } from "../../../ui/index";
import { relativeTime } from "../../engagements/format";
import { useCaptureNotice } from "../../terminal/useCaptureNotice";
import { proofWarning } from "../../../engines/capture/proofShot";
import { useProofNotice } from "../../terminal/useProofNotice";
import { useScreenshotNotice } from "../../terminal/useScreenshotNotice";
import { bellLabel, staysUntilActedOn, unreadCount, useNotificationStore, type Notice, type SavedShot } from "../useNotificationStore";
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
 * What sits above the Bell, 8px over the frame's bottom edge at its right (§1.5, cell 10): the newest notice's toast,
 * and the popover, which opens at the toast's place with their right edges aligned. Neither covers the terminal's
 * newest lines at the left, and neither resizes a session.
 */
export function NotificationsLayer() {
  const notices = useNotificationStore((s) => s.notices);
  const toast = useNotificationStore((s) => s.toast);
  const open = useNotificationStore((s) => s.open);
  const toasting = open ? undefined : notices.find((n) => n.id === toast);
  // Where focus was when the popover opened, to go back to on Esc or Close. A click outside keeps its own, and an Edit
  // leaves focus to the edit it opens.
  const returnTo = useRef<HTMLElement | null>(null);
  const leaveFocus = useRef(false);
  const setOpen = useNotificationStore((s) => s.setOpen);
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
            leaveFocus.current = false;
            content.current?.focus();
          }}
          onInteractOutside={() => {
            leaveFocus.current = true;
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!leaveFocus.current && returnTo.current?.isConnected) returnTo.current.focus();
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
                <NoticeRow
                  key={n.id}
                  notice={n}
                  onActed={() => content.current?.focus()}
                  onLeave={() => {
                    leaveFocus.current = true;
                    setOpen(false);
                  }}
                />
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
  tone: "accent" | "muted" | "warn";
  text: string;
  /** The text as it shows, when it is more than plain text (a proof warning's `ip a` or `ipconfig` in mono). */
  shown?: ReactNode;
  /** A warning: its toast's text is in --warn and wraps to two lines rather than truncating. */
  warn?: boolean;
  /** Its Edit (a screenshot's, while its entry is there): opens the entry's edit in the log, in Caption. */
  edit: (() => void) | null;
  /** Its Undo, while the entry can still be undone. */
  undo: { busy: boolean; run: () => Promise<boolean> } | null;
  /** Its Retake (a proof whose shot misses the IP, or that has none); disabled while no pane draws the flag's session. */
  retake?: { busy: boolean; disabled: boolean; run: () => Promise<boolean> } | null;
}

/** A notice's view, from the hook for its kind: each kind is its own component, so each calls its own hooks. */
function WithView({ notice, children }: { notice: Notice; children: (view: NoticeView) => ReactNode }) {
  if (notice.kind === "capture") return <CaptureView notice={notice}>{children}</CaptureView>;
  if (notice.kind === "screenshot") return <ScreenshotView shot={notice.shot}>{children}</ScreenshotView>;
  if (notice.kind === "proof") return <ProofView notice={notice}>{children}</ProofView>;
  return children({ icon: WarningCircle, tone: "warn", text: notice.message, edit: null, undo: null });
}

function CaptureView({ notice, children }: { notice: Extract<Notice, { kind: "capture" }>; children: (view: NoticeView) => ReactNode }) {
  const capture = useCaptureNotice(notice.event);
  return children({
    icon: Check,
    tone: "accent",
    text: capture.text,
    edit: null,
    undo: capture.canUndo ? { busy: capture.undoing, run: capture.undo } : null,
  });
}

/**
 * A flag Capture filed with its pane's screenshot (§2.3, Proof). The IP shown: Check in --accent, the text, then Undo.
 * The IP missing: WarningCircle in --warn, the warning with `ip a` in mono (`ipconfig` on a Windows host), then Retake;
 * no Undo, as drawn. No screenshot could be made (RAV-308): the same warning's shape, saying so, with Retake.
 */
function ProofView({ notice, children }: { notice: Extract<Notice, { kind: "proof" }>; children: (view: NoticeView) => ReactNode }) {
  const proof = useProofNotice(notice);
  const retake = { busy: proof.retaking, disabled: !proof.canRetake, run: proof.retake };
  if (proof.noShot) {
    return children({ icon: WarningCircle, tone: "warn", text: proof.text, warn: true, edit: null, undo: null, retake });
  }
  if (proof.missing) {
    const warning = proofWarning(proof.missing, proof.windows);
    return children({
      icon: WarningCircle,
      tone: "warn",
      text: proof.text,
      shown: (
        <>
          {warning.before}
          <span className="notifications__mono">{warning.command}</span>
          {warning.after}
        </>
      ),
      warn: true,
      edit: null,
      undo: null,
      retake,
    });
  }
  return children({
    icon: Check,
    tone: "accent",
    text: proof.text,
    edit: null,
    undo: proof.canUndo ? { busy: proof.undoing, run: proof.undo } : null,
  });
}

/**
 * A pane screenshot (§2.3): Camera in --muted, then Edit and Undo while its entry is in the log. Saved but with a step
 * after it failed, it says so beside a WarningCircle in --warn, and keeps Edit and Undo.
 */
function ScreenshotView({ shot, children }: { shot: SavedShot; children: (view: NoticeView) => ReactNode }) {
  const screenshot = useScreenshotNotice(shot);
  return children({
    icon: shot.problem ? WarningCircle : Camera,
    tone: shot.problem ? "warn" : "muted",
    text: shot.problem ?? screenshot.text,
    edit: screenshot.saved ? screenshot.edit : null,
    undo: screenshot.saved ? { busy: screenshot.undoing, run: screenshot.undo } : null,
  });
}

/**
 * The newest notice's toast (§1.5, cell 10): icon, text, Edit for a screenshot, Undo, Retake for a proof missing its IP
 * or its screenshot, then X "Dismiss". Edit marks it read and opens the entry's edit. It shows for 5s, held while hovered or focused, then
 * goes into Notifications unread; Undo or Dismiss marks it read. A proof missing its IP stays until Retake shows the IP
 * or Dismiss (§2.3), as does one with no screenshot (RAV-308), and its text wraps to two lines rather than truncating. A click on it never takes focus from
 * where it is (the terminal keeps its keys); reached with Tab, focus goes back where it came from when it closes.
 */
function NoticeToast({ notice }: { notice: Notice }) {
  return <WithView notice={notice}>{(view) => <NoticeToastOf notice={notice} view={view} />}</WithView>;
}

function NoticeToastOf({ notice, view }: { notice: Notice; view: NoticeView }) {
  const endToast = useNotificationStore((s) => s.endToast);
  const settle = useNotificationStore((s) => s.settle);
  const stays = staysUntilActedOn(notice);
  const timeout = useCallback(() => {
    if (!stays) endToast(notice.id);
  }, [endToast, notice.id, stays]);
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
      <span className={cx("notice-toast__text", view.warn && "notice-toast__text--warn")} title={view.warn ? undefined : view.text}>
        {view.shown ?? view.text}
      </span>
      {view.edit && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            settle(notice.id);
            view.edit?.();
          }}
        >
          Edit
        </Button>
      )}
      {view.undo && (
        <Button variant="ghost" size="sm" disabled={view.undo.busy} onClick={() => void view.undo?.run().then((done) => done && close())}>
          Undo
        </Button>
      )}
      {view.retake && (
        <Button variant="ghost" size="sm" disabled={view.retake.busy || view.retake.disabled} onClick={() => void view.retake?.run()}>
          Retake
        </Button>
      )}
      <IconButton icon={X} label="Dismiss" onClick={close} />
    </div>
  );
}

/**
 * One of the three most recent, in the open popover: icon (1px lower, to sit on the text's first line), the text over
 * when it came, then its actions. Rows have no Dismiss. Edit closes the popover and leaves focus to the edit it opens.
 */
function NoticeRow({ notice, onActed, onLeave }: { notice: Notice; onActed: () => void; onLeave: () => void }) {
  return <WithView notice={notice}>{(view) => <NoticeRowOf notice={notice} view={view} onActed={onActed} onLeave={onLeave} />}</WithView>;
}

function NoticeRowOf({ notice, view, onActed, onLeave }: { notice: Notice; view: NoticeView; onActed: () => void; onLeave: () => void }) {
  const now = useNow();
  return (
    <li className="notice-row">
      <view.icon size={16} className={`notice-row__icon notice-row__icon--${view.tone}`} aria-hidden />
      <span className="notice-row__body">
        <span className="notice-row__text" title={view.text}>
          {view.shown ?? view.text}
        </span>
        <span className="notice-row__when">{noticeWhen(notice.at, now)}</span>
      </span>
      {view.edit && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onLeave();
            view.edit?.();
          }}
        >
          Edit
        </Button>
      )}
      {view.undo && (
        <Button variant="ghost" size="sm" disabled={view.undo.busy} onClick={() => void view.undo?.run().then((done) => done && onActed())}>
          Undo
        </Button>
      )}
      {view.retake && (
        <Button variant="ghost" size="sm" disabled={view.retake.busy || view.retake.disabled} onClick={() => void view.retake?.run()}>
          Retake
        </Button>
      )}
    </li>
  );
}
