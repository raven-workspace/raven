import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const undo = vi.hoisted(() => ({ undoCaptured: vi.fn<(qc: unknown, engagementId: string, entryId: string) => Promise<void>>() }));
vi.mock("../../../features/capture/terminalCapture", () => undo);
vi.mock("../../../features/hosts/queries", () => ({ useHosts: () => ({ data: [{ id: "h1", name: "zzweb01" }] }) }));
const lock = vi.hoisted(() => ({ reportError: vi.fn(), onLockedError: vi.fn() }));
vi.mock("../../../lib/lockSignal", () => lock);

import { useCaptureStore, type CaptureEvent } from "../../../features/capture/useCaptureStore";
import { useCaptureNoticeStore } from "../../../features/terminal/useCaptureNoticeStore";
import { NotificationsBell, NotificationsLayer, NotificationsRoot, noticeWhen } from "../../../features/workspace/Notifications/Notifications";
import { bellLabel, NOTICES_KEPT, unreadCount, useNotificationStore, type NoticeBody } from "../../../features/workspace/useNotificationStore";
import { makeQueryClient } from "../../../lib/queryClient";
import { RavenError } from "../../../types/errors";

/** Capture filed (or skipped) command `commandId`, as the drain records it. */
function record(commandId: number, outcome: "filed" | "skipped" = "filed", lines = [`${commandId} services updated on zzweb01`]) {
  const base = { commandId, sessionId: "s1", engagementId: "e1" };
  const event: CaptureEvent =
    outcome === "filed"
      ? { ...base, outcome, entryId: `l${commandId}`, hostIds: ["h1"], summary: { wins: [], counts: lines, ticks: [] }, error: null }
      : { ...base, outcome: "skipped", reason: "housekeeping" };
  act(() => useCaptureStore.getState().record(event));
}

const capture = (commandId: number): NoticeBody => ({
  kind: "capture",
  event: { commandId, sessionId: "s1", engagementId: "e1", outcome: "filed", entryId: `l${commandId}`, hostIds: [], summary: null, error: null },
});

/** The status bar's Bell and what sits above it, as StatusBar lays them out. */
function mount() {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <button type="button">Elsewhere</button>
      <NotificationsRoot>
        <div className="status-bar">
          <NotificationsBell />
        </div>
        <NotificationsLayer />
      </NotificationsRoot>
    </QueryClientProvider>,
  );
}

const bell = () => screen.getByRole("button", { name: /^Notifications/ });
const toast = () => screen.queryByRole("status");

beforeEach(() => {
  useCaptureStore.getState().reset();
  useNotificationStore.getState().reset();
  useCaptureNoticeStore.setState({ undone: [] });
  vi.clearAllMocks();
  undo.undoCaptured.mockImplementation(async (_qc, _engagementId, entryId) => useCaptureStore.getState().undone(entryId));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the notification store (design spec §1.5, cell 10)", () => {
  const store = () => useNotificationStore.getState();

  it("toasts a new notice, unread, and keeps the three most recent, newest first", () => {
    for (const id of [1, 2, 3, 4]) store().notify(capture(id), id * 1000);
    expect(store().notices.map((n) => n.event.commandId)).toEqual([4, 3, 2]);
    expect(store().notices).toHaveLength(NOTICES_KEPT);
    expect(store().toast).toBe(store().notices[0]!.id);
    expect(unreadCount(store())).toBe(3);
  });

  it("a toast that times out stays unread; Undo or Dismiss (settle) marks it read", () => {
    store().notify(capture(1));
    const id = store().notices[0]!.id;
    store().endToast(id);
    expect(store().toast).toBeNull();
    expect(unreadCount(store())).toBe(1);
    store().settle(id);
    expect(unreadCount(store())).toBe(0);
  });

  it("opening marks everything read and takes the toast away; a notice while open shows in the list, read, with no toast", () => {
    store().notify(capture(1));
    store().notify(capture(2));
    store().setOpen(true);
    expect(store().toast).toBeNull();
    expect(unreadCount(store())).toBe(0);
    store().notify(capture(3));
    expect(store().toast).toBeNull();
    expect(store().notices[0]).toMatchObject({ read: true });
    store().setOpen(false);
    expect(unreadCount(store())).toBe(0);
  });

  it("names the Bell by what is unread", () => {
    expect(bellLabel(0)).toBe("Notifications");
    expect(bellLabel(1)).toBe("Notifications, 1 unread");
  });

  it("each command Capture files raises one notice; a skipped one, an Undo or a lock raise none", () => {
    record(1);
    record(2, "skipped");
    expect(store().notices.map((n) => n.event.commandId)).toEqual([1]);
    act(() => useCaptureStore.getState().undone("l1"));
    expect(store().notices).toHaveLength(1);
    act(() => useCaptureStore.getState().reset());
    expect(store().notices).toHaveLength(1);
  });
});

describe("noticeWhen", () => {
  it("says when, as the row does", () => {
    expect(noticeWhen(1_000_000, 1_000_000)).toBe("Just now");
    expect(noticeWhen(0, 8 * 60_000)).toBe("8m ago");
  });
});

describe("the Bell and its toast (design spec §1.5, cell 10; §2.3)", () => {
  it("is a regular Bell with nothing unread, and fills once a capture comes", () => {
    mount();
    expect(bell()).toHaveAccessibleName("Notifications");
    expect(bell()).not.toHaveClass("notifications-bell--unread");
    record(7);
    expect(bell()).toHaveAccessibleName("Notifications, 1 unread");
    expect(bell()).toHaveClass("notifications-bell--unread");
  });

  it("toasts a capture: Check, what was captured, Undo, then Dismiss", () => {
    mount();
    record(3);
    const t = toast()!;
    expect(t).toHaveClass("notice-toast");
    expect(t).toHaveTextContent("3 services captured to zzweb01");
    const buttons = within(t).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Undo", "Dismiss"]);
  });

  it("names the place the capture went when its output filed nothing", () => {
    mount();
    record(3, "filed", []);
    expect(toast()).toHaveTextContent("Captured to zzweb01");
  });

  it("goes after 5s into Notifications, still unread; hovering holds it", () => {
    vi.useFakeTimers();
    mount();
    record(7);
    fireEvent.mouseEnter(toast()!);
    act(() => vi.advanceTimersByTime(6000));
    expect(toast()).not.toBeNull();
    fireEvent.mouseLeave(toast()!);
    act(() => vi.advanceTimersByTime(5000));
    expect(toast()).toBeNull();
    expect(bell()).toHaveAccessibleName("Notifications, 1 unread");
  });

  it("a newer notice takes the toast's place; the older one stays unread", () => {
    mount();
    record(1);
    record(2);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(toast()).toHaveTextContent("2 services captured to zzweb01");
    expect(bell()).toHaveAccessibleName("Notifications, 2 unread");
  });

  it("Dismiss takes the toast away and marks it read; the entry stays", async () => {
    const user = userEvent.setup();
    mount();
    record(7);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(toast()).toBeNull();
    expect(bell()).toHaveAccessibleName("Notifications");
    expect(undo.undoCaptured).not.toHaveBeenCalled();
  });

  it("Undo removes the entry, records the undo for the pane's marks, and takes the toast away, read", async () => {
    const user = userEvent.setup();
    mount();
    record(7);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo.undoCaptured).toHaveBeenCalledWith(expect.anything(), "e1", "l7");
    await waitFor(() => expect(toast()).toBeNull());
    expect(useCaptureNoticeStore.getState().undone).toEqual([{ sessionId: "s1", commandId: 7 }]);
    expect(bell()).toHaveAccessibleName("Notifications");
  });

  it("a failed Undo keeps the toast and its Undo, and reports the error", async () => {
    const user = userEvent.setup();
    undo.undoCaptured.mockRejectedValueOnce(new RavenError("io", "disk full"));
    mount();
    record(7);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    expect(toast()).not.toBeNull();
    expect(lock.reportError).toHaveBeenCalled();
  });

  it("a press on the toast leaves focus where it was", () => {
    mount();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    record(7);
    const press = fireEvent.mouseDown(screen.getByRole("button", { name: "Undo" }));
    expect(press).toBe(false);
    expect(elsewhere).toHaveFocus();
  });

  it("Dismiss reached by keyboard gives focus back where it came from", async () => {
    const user = userEvent.setup();
    mount();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    record(7);
    elsewhere.focus();
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    act(() => dismiss.focus());
    fireEvent.focus(dismiss, { relatedTarget: elsewhere });
    await user.keyboard("{Enter}");
    expect(toast()).toBeNull();
    expect(elsewhere).toHaveFocus();
  });
});

describe("the Bell open (design spec §1.5, cell 10)", () => {
  it("lists the three most recent, newest first, each with when and its Undo; opening marks them read and presses the Bell", async () => {
    const user = userEvent.setup();
    mount();
    for (const id of [1, 2, 3, 4]) record(id);
    await user.click(bell());
    const dialog = screen.getByRole("dialog", { name: "Notifications" });
    expect(toast()).toBeNull();
    expect(bell()).toHaveAccessibleName("Notifications");
    expect(bell()).toHaveAttribute("data-state", "open");
    expect(bell()).toHaveAttribute("aria-expanded", "true");
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector(".notice-row__text")?.textContent)).toEqual([
      "4 services captured to zzweb01",
      "3 services captured to zzweb01",
      "2 services captured to zzweb01",
    ]);
    for (const row of rows) {
      expect(row).toHaveTextContent("Just now");
      expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Undo"]);
    }
    expect(within(dialog).getByRole("button", { name: "Close notifications" })).toBeInTheDocument();
  });

  it("Undo from a row undoes that entry; the row stays, without Undo", async () => {
    const user = userEvent.setup();
    mount();
    record(1);
    record(2);
    await user.click(bell());
    const dialog = screen.getByRole("dialog", { name: "Notifications" });
    const older = within(dialog).getAllByRole("listitem")[1]!;
    await user.click(within(older).getByRole("button", { name: "Undo" }));
    expect(undo.undoCaptured).toHaveBeenCalledWith(expect.anything(), "e1", "l1");
    await waitFor(() => expect(within(older).queryByRole("button", { name: "Undo" })).toBeNull());
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("dialog", { name: "Notifications" })).toBeInTheDocument();
  });

  it("Esc only closes it, and focus goes back to the Bell it opened from", async () => {
    const user = userEvent.setup();
    mount();
    record(1);
    await user.click(bell());
    expect(screen.getByRole("dialog", { name: "Notifications" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bell()).toHaveFocus();
    expect(undo.undoCaptured).not.toHaveBeenCalled();
    expect(bell()).toHaveAccessibleName("Notifications");
  });

  it("Close closes it", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(bell());
    await user.click(screen.getByRole("button", { name: "Close notifications" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a click outside closes it", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(bell());
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
