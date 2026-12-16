import { create } from "zustand";
import { useCaptureStore } from "../capture/useCaptureStore";
import type { FiledEvent } from "../terminal/useCaptureNoticeStore";

/** How many notices Notifications keeps (design spec §1.5, cell 10): the three most recent. */
export const NOTICES_KEPT = 3;

/** A screenshot the terminal saved (Screenshot pane, design spec §2.3): its entry, and the hosts it went on. */
export interface SavedShot {
  engagementId: string;
  entryId: string;
  hostIds: readonly string[];
  /** What failed after the entry was saved (`EntryChangeError`'s words), or null when nothing did. */
  problem: string | null;
}

/** What a notice is about: a command Capture filed, a flag it filed with its pane's screenshot, or a pane screenshot (saved or not). */
export type NoticeBody =
  | { kind: "capture"; event: FiledEvent }
  /** A flag Capture filed (Proof, §2.3): `missing` is the IP its screenshot doesn't show, null when it shows it (or
   *  there is none to check); `noShot` says it was saved without a screenshot, none could be made (RAV-308). A Retake
   *  changes both. */
  | { kind: "proof"; event: FiledEvent; missing: string | null; noShot: boolean }
  | { kind: "screenshot"; shot: SavedShot }
  /** A pane screenshot that wasn't saved, and why. */
  | { kind: "screenshot-failed"; message: string };

/** A notice: what it is about, when it came, and whether it has been seen. */
export type Notice = NoticeBody & { id: number; at: number; read: boolean };

interface NotificationState {
  /** Newest first, at most `NOTICES_KEPT`. */
  notices: Notice[];
  /** The notice showing as a toast above the Bell, if any. */
  toast: number | null;
  /** Whether the Bell's popover is open. */
  open: boolean;
  /** A new notice: it toasts, unread, unless Notifications is open, where it shows at once and so is read. */
  notify: (body: NoticeBody, at?: number) => void;
  /** The toast timed out: it goes into Notifications, still unread. */
  endToast: (id: number) => void;
  /** Undo or Dismiss on a notice: it is read, and its toast goes. */
  settle: (id: number) => void;
  /** A proof's Retake is in: `missing` is what the new shot doesn't show, and the flag has a screenshot now. The
   *  notice keeps its place and its toast. */
  retaken: (id: number, missing: string | null) => void;
  /** Opening marks everything read and takes the toast away; it sits where the popover opens. */
  setOpen: (open: boolean) => void;
  /** The vault locked: notices name engagement entries, so they go. */
  reset: () => void;
}

let nextId = 1;

/**
 * Notifications (design spec §1.5, cell 10; §2.3): the notices Raven raises (Capture's, its proofs' and the pane screenshots'), each shown once as a
 * toast above the status bar's Bell, then kept, the three most recent, in the Bell's popover. The Bell fills while any
 * is unread. Nothing here holds captured text: a notice names its entry and hosts, as the capture store does.
 */
export const useNotificationStore = create<NotificationState>((set) => ({
  notices: [],
  toast: null,
  open: false,
  notify: (body, at = Date.now()) =>
    set((s) => {
      const notice: Notice = { ...body, id: nextId++, at, read: s.open };
      const notices = [notice, ...s.notices].slice(0, NOTICES_KEPT);
      // A proof warning stays until Retake or Dismiss (§2.3): a newer notice waits, unread, in Notifications.
      const held = s.notices.find((n) => n.id === s.toast);
      const keep = s.open || (held && staysUntilActedOn(held) && notices.includes(held));
      return { notices, toast: keep ? s.toast : notice.id };
    }),
  endToast: (id) => set((s) => (s.toast === id ? { toast: null } : s)),
  settle: (id) =>
    set((s) => ({
      notices: s.notices.map((n) => (n.id === id && !n.read ? { ...n, read: true } : n)),
      toast: s.toast === id ? null : s.toast,
    })),
  retaken: (id, missing) =>
    set((s) => ({ notices: s.notices.map((n) => (n.id === id && n.kind === "proof" ? { ...n, missing, noShot: false } : n)) })),
  setOpen: (open) =>
    set((s) => (open ? { open, toast: null, notices: s.notices.map((n) => (n.read ? n : { ...n, read: true })) } : { open })),
  reset: () => set({ notices: [], toast: null, open: false }),
}));

/** Whether a notice's toast stays until it is acted on rather than timing out: a proof whose shot misses the IP (§2.3),
 *  or one saved with no screenshot (RAV-308). */
export const staysUntilActedOn = (n: NoticeBody): boolean => n.kind === "proof" && (n.missing !== null || n.noShot);

/** How many kept notices are unread. */
export const unreadCount = (s: Pick<NotificationState, "notices">): number => s.notices.filter((n) => !n.read).length;

/** The Bell's accessible name: "Notifications", or "Notifications, 1 unread". */
export const bellLabel = (unread: number): string => (unread > 0 ? `Notifications, ${unread} unread` : "Notifications");

// Each command Capture files raises its notice (§2.3): the capture store appends it, newest last. An Undo, which takes
// an event out, or the store letting its oldest go, raises nothing.
useCaptureStore.subscribe((state, prev) => {
  const last = state.events.at(-1);
  if (!last || last.outcome !== "filed" || prev.events.includes(last)) return;
  const notify = useNotificationStore.getState().notify;
  if (last.proof) notify({ kind: "proof", event: last, missing: last.proof.missing, noShot: last.proof.noShot });
  else notify({ kind: "capture", event: last });
});
