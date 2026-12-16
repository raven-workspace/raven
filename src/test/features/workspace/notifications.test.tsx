import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const undo = vi.hoisted(() => ({ undoCaptured: vi.fn<(qc: unknown, engagementId: string, entryId: string) => Promise<void>>() }));
vi.mock("../../../features/capture/terminalCapture", () => undo);
vi.mock("../../../features/hosts/queries", () => ({ useHosts: () => ({ data: [{ id: "h1", name: "zzweb01" }] }) }));
// The log, as the screenshot notices read it (whether their entry is still there), and the delete their Undo runs.
const log = vi.hoisted(() => ({ entries: [] as { id: string }[] }));
vi.mock("../../../features/log/queries", () => ({ useLog: () => ({ data: log.entries }) }));
const change = vi.hoisted(() => ({ entryChanged: vi.fn<(args: unknown) => Promise<unknown>>() }));
vi.mock("../../../features/log/entryChange", () => change);
const lock = vi.hoisted(() => ({ reportError: vi.fn(), onLockedError: vi.fn() }));
vi.mock("../../../lib/lockSignal", () => lock);
// Retake's save: the flag entry's screenshot replaced.
const store = vi.hoisted(() => ({ api: { logFlagSetImage: vi.fn() } }));
vi.mock("../../../lib/api", () => store);

import { useCaptureStore, type CaptureEvent } from "../../../features/capture/useCaptureStore";
import { useCaptureNoticeStore } from "../../../features/terminal/useCaptureNoticeStore";
import { registerPane } from "../../../features/terminal/paneShots";
import { NotificationsBell, NotificationsLayer, NotificationsRoot, noticeWhen } from "../../../features/workspace/Notifications/Notifications";
import { bellLabel, NOTICES_KEPT, unreadCount, useNotificationStore, type NoticeBody } from "../../../features/workspace/useNotificationStore";
import { makeQueryClient } from "../../../lib/queryClient";
import { RavenError } from "../../../types/errors";

/** Capture filed (or skipped) command `commandId`, as the drain records it. */
function record(commandId: number, outcome: "filed" | "skipped" = "filed", lines = [`${commandId} services updated on zzweb01`]) {
  const base = { commandId, sessionId: "s1", engagementId: "e1" };
  const event: CaptureEvent =
    outcome === "filed"
      ? { ...base, outcome, entryId: `l${commandId}`, hostIds: ["h1"], summary: { wins: [], counts: lines, ticks: [] }, lines: [], error: null }
      : { ...base, outcome: "skipped", reason: "housekeeping" };
  act(() => useCaptureStore.getState().record(event));
}

const capture = (commandId: number): NoticeBody => ({
  kind: "capture",
  event: { commandId, sessionId: "s1", engagementId: "e1", outcome: "filed", entryId: `l${commandId}`, hostIds: [], summary: null, lines: [], error: null },
});

/** Capture filed command `commandId`'s flag with its pane's screenshot; `missing` is the IP the shot doesn't show, and
 *  `noShot` says it was saved with none (RAV-308). */
function recordProof(commandId: number, missing: string | null, flagKind: "local" | "proof" = "proof", windows = false, noShot = false) {
  const event: CaptureEvent = {
    commandId, sessionId: "s1", engagementId: "e1", outcome: "filed", entryId: `l${commandId}`, hostIds: ["h1"], summary: null, lines: [], error: null,
    proof: { flagKind, ip: "10.10.11.42", missing, windows, noShot },
  };
  act(() => useCaptureStore.getState().record(event));
}

/** A pane screenshot saved as entry `entryId` on `hostIds`. */
const shot = (entryId: string, hostIds: string[] = ["h1"]): NoticeBody => ({ kind: "screenshot", shot: { engagementId: "e1", entryId, hostIds, problem: null } });

/** Where the app is, as the router has it, with the state it was sent there with. */
let at: { path: string; state: unknown } = { path: "", state: null };
function Where() {
  const location = useLocation();
  useEffect(() => {
    at = { path: location.pathname + location.search, state: location.state };
  });
  return null;
}

/** The status bar's Bell and what sits above it, as StatusBar lays them out. */
function mount() {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={["/e/e1/h/h1"]}>
        <Where />
        <button type="button">Elsewhere</button>
        <NotificationsRoot>
          <div className="status-bar">
            <NotificationsBell />
          </div>
          <NotificationsLayer />
        </NotificationsRoot>
      </MemoryRouter>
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
  log.entries = [{ id: "shot1" }];
  change.entryChanged.mockResolvedValue({});
  undo.undoCaptured.mockImplementation(async (_qc, _engagementId, entryId) => useCaptureStore.getState().undone(entryId));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the notification store (design spec §1.5, cell 10)", () => {
  const store = () => useNotificationStore.getState();

  it("toasts a new notice, unread, and keeps the three most recent, newest first", () => {
    for (const id of [1, 2, 3, 4]) store().notify(capture(id), id * 1000);
    expect(store().notices.map((n) => (n.kind === "capture" ? n.event.commandId : null))).toEqual([4, 3, 2]);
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
    expect(store().notices.map((n) => (n.kind === "capture" ? n.event.commandId : null))).toEqual([1]);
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

describe("a pane screenshot's notice (design spec §2.3)", () => {
  it("toasts Camera, where it was saved, then Edit, Undo and Dismiss", () => {
    mount();
    act(() => useNotificationStore.getState().notify(shot("shot1")));
    const t = toast()!;
    expect(t).toHaveTextContent("Screenshot saved to zzweb01");
    expect(t.querySelector(".notice-toast__icon")).toHaveClass("notice-toast__icon--muted");
    expect(within(t).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Edit", "Undo", "Dismiss"]);
  });

  it("names the engagement log when it went on no host", () => {
    mount();
    act(() => useNotificationStore.getState().notify(shot("shot1", [])));
    expect(toast()).toHaveTextContent("Screenshot saved to the engagement log");
  });

  it("Undo deletes the entry and takes the toast away, read", async () => {
    const user = userEvent.setup();
    mount();
    act(() => useNotificationStore.getState().notify(shot("shot1")));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(change.entryChanged).toHaveBeenCalledWith(expect.objectContaining({ engagementId: "e1", change: { change: "deleted", id: "shot1" } }));
    await waitFor(() => expect(toast()).toBeNull());
    expect(bell()).toHaveAccessibleName("Notifications");
  });

  it("Edit opens its host's log tab (design §2.7), to edit the entry, and marks it read", async () => {
    const user = userEvent.setup();
    mount();
    act(() => useNotificationStore.getState().notify(shot("shot1")));
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(at).toEqual({ path: "/e/e1/log/h1", state: { editEntry: "shot1" } });
    expect(toast()).toBeNull();
    expect(bell()).toHaveAccessibleName("Notifications");
    expect(change.entryChanged).not.toHaveBeenCalled();
  });

  it("its row in Notifications keeps Edit and Undo; Edit closes the popover and opens the edit", async () => {
    const user = userEvent.setup();
    mount();
    act(() => useNotificationStore.getState().notify(shot("shot1")));
    await user.click(bell());
    const row = within(screen.getByRole("dialog", { name: "Notifications" })).getByRole("listitem");
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Edit", "Undo"]);
    await user.click(within(row).getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(at).toEqual({ path: "/e/e1/log/h1", state: { editEntry: "shot1" } });
  });

  it("saved but with a step after it failed, it says so in --warn, and keeps Edit and Undo", () => {
    mount();
    act(() =>
      useNotificationStore.getState().notify({
        kind: "screenshot",
        shot: { engagementId: "e1", entryId: "shot1", hostIds: ["h1"], problem: "Saved the entry, but the checklist didn't update." },
      }),
    );
    const t = toast()!;
    expect(t).toHaveTextContent("Saved the entry, but the checklist didn't update.");
    expect(t.querySelector(".notice-toast__icon")).toHaveClass("notice-toast__icon--warn");
    expect(within(t).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Edit", "Undo", "Dismiss"]);
  });

  it("once its entry is gone, Edit and Undo go", () => {
    log.entries = [];
    mount();
    act(() => useNotificationStore.getState().notify(shot("shot1")));
    expect(within(toast()!).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Dismiss"]);
  });
});

describe("a proof's notice (design spec §2.3, Proof)", () => {
  let unregister: (() => void) | null = null;
  afterEach(() => {
    unregister?.();
    unregister = null;
  });
  /** The flag's session drawn in a pane that shows `text`. */
  const drawPane = (text: string) => {
    const shoot = vi.fn(async () => ({ png: new Blob(["retaken"], { type: "image/png" }), text }));
    act(() => {
      unregister = registerPane("s1", { shoot });
    });
    return shoot;
  };
  const labels = (el: HTMLElement) => within(el).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);

  beforeEach(() => {
    store.api.logFlagSetImage.mockResolvedValue({ id: "l5", content: { kind: "flag", flagKind: "proof", value: "x", attachmentId: "a1" } });
  });

  it("the IP shown: Check in --accent, what was captured, Undo, then Dismiss; one notice, not Capture's too", () => {
    mount();
    recordProof(5, null);
    const t = toast()!;
    expect(t).toHaveTextContent("proof.txt captured to zzweb01, with a screenshot");
    expect(t.querySelector(".notice-toast__icon")).toHaveClass("notice-toast__icon--accent");
    expect(t.querySelector(".notice-toast__text")).not.toHaveClass("notice-toast__text--warn");
    expect(labels(t)).toEqual(["Undo", "Dismiss"]);
    expect(useNotificationStore.getState().notices.map((n) => n.kind)).toEqual(["proof"]);
  });

  it("the IP shown goes after 5s like the others", () => {
    vi.useFakeTimers();
    mount();
    recordProof(5, null);
    act(() => vi.advanceTimersByTime(5000));
    expect(toast()).toBeNull();
    expect(bell()).toHaveAccessibleName("Notifications, 1 unread");
  });

  it("Undo removes the flag entry, as a capture's does", async () => {
    const user = userEvent.setup();
    mount();
    recordProof(5, null);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo.undoCaptured).toHaveBeenCalledWith(expect.anything(), "e1", "l5");
    await waitFor(() => expect(toast()).toBeNull());
  });

  it("the IP missing: WarningCircle and the warning in --warn, `ip a` in mono, Retake, then Dismiss", () => {
    drawPane("");
    mount();
    recordProof(5, "10.10.11.42", "local");
    const t = toast()!;
    expect(t).toHaveTextContent("The screenshot doesn’t show 10.10.11.42. Run ip a, then retake.");
    expect(t.querySelector(".notice-toast__icon")).toHaveClass("notice-toast__icon--warn");
    expect(t.querySelector(".notice-toast__text")).toHaveClass("notice-toast__text--warn");
    expect(within(t).getByText("ip a")).toHaveClass("notifications__mono");
    expect(labels(t)).toEqual(["Retake", "Dismiss"]);
  });

  it("the IP missing on a Windows host: `ipconfig` in mono instead of `ip a` (RAV-311)", () => {
    drawPane("");
    mount();
    recordProof(5, "10.10.11.42", "proof", true);
    const t = toast()!;
    expect(t).toHaveTextContent("The screenshot doesn’t show 10.10.11.42. Run ipconfig, then retake.");
    expect(within(t).getByText("ipconfig")).toHaveClass("notifications__mono");
    expect(within(t).queryByText("ip a")).toBeNull();
  });

  it("the IP missing stays until Retake or Dismiss, instead of timing out; newer notices wait in Notifications", () => {
    vi.useFakeTimers();
    mount();
    recordProof(5, "10.10.11.42");
    act(() => vi.advanceTimersByTime(60_000));
    expect(toast()).toHaveTextContent("10.10.11.42");
    record(6);
    expect(toast()).toHaveTextContent("10.10.11.42");
    expect(bell()).toHaveAccessibleName("Notifications, 2 unread");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(toast()).toBeNull();
  });

  it("Retake shoots the pane again, replaces the screenshot and re-checks: shown now, it becomes the IP-shown toast", async () => {
    const user = userEvent.setup();
    const shoot = drawPane("inet 10.10.11.42/24 brd 10.10.11.255");
    mount();
    recordProof(5, "10.10.11.42");
    await user.click(screen.getByRole("button", { name: "Retake" }));
    await waitFor(() => expect(toast()).toHaveTextContent("proof.txt captured to zzweb01, with a screenshot"));
    expect(shoot).toHaveBeenCalledTimes(1);
    expect(store.api.logFlagSetImage).toHaveBeenCalledWith("l5", { mime: "image/png", dataBase64: btoa("retaken") });
    expect(labels(toast()!)).toEqual(["Undo", "Dismiss"]);
  });

  it("a Retake that still misses the IP keeps the warning and its Retake", async () => {
    const user = userEvent.setup();
    drawPane("still no address here");
    mount();
    recordProof(5, "10.10.11.42");
    await user.click(screen.getByRole("button", { name: "Retake" }));
    await waitFor(() => expect(store.api.logFlagSetImage).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Retake" })).toBeEnabled());
    expect(toast()).toHaveTextContent("The screenshot doesn’t show 10.10.11.42");
  });

  it("a failed Retake keeps the warning, and reports the error", async () => {
    const user = userEvent.setup();
    store.api.logFlagSetImage.mockRejectedValueOnce(new RavenError("io", "disk full"));
    drawPane("inet 10.10.11.42/24");
    mount();
    recordProof(5, "10.10.11.42");
    await user.click(screen.getByRole("button", { name: "Retake" }));
    await waitFor(() => expect(lock.reportError).toHaveBeenCalled());
    expect(toast()).toHaveTextContent("10.10.11.42");
  });

  it("no screenshot (RAV-308): WarningCircle and the warning in --warn, Retake, then Dismiss; it stays until acted on", () => {
    vi.useFakeTimers();
    drawPane("");
    mount();
    recordProof(5, null, "proof", false, true);
    const t = toast()!;
    expect(t).toHaveTextContent("No screenshot: the terminal wasn’t showing");
    expect(t.querySelector(".notice-toast__icon")).toHaveClass("notice-toast__icon--warn");
    expect(t.querySelector(".notice-toast__text")).toHaveClass("notice-toast__text--warn");
    expect(labels(t)).toEqual(["Retake", "Dismiss"]);
    act(() => vi.advanceTimersByTime(60_000));
    expect(toast()).toHaveTextContent("No screenshot");
  });

  it("Retake on a proof with no screenshot gives it one and checks it: shown, it becomes the IP-shown toast", async () => {
    const user = userEvent.setup();
    const shoot = drawPane("inet 10.10.11.42/24");
    mount();
    recordProof(5, null, "proof", false, true);
    await user.click(screen.getByRole("button", { name: "Retake" }));
    await waitFor(() => expect(toast()).toHaveTextContent("proof.txt captured to zzweb01, with a screenshot"));
    expect(shoot).toHaveBeenCalledTimes(1);
    expect(store.api.logFlagSetImage).toHaveBeenCalledWith("l5", { mime: "image/png", dataBase64: btoa("retaken") });
  });

  it("Retake is off while no pane draws the flag's session", () => {
    mount();
    recordProof(5, "10.10.11.42");
    expect(screen.getByRole("button", { name: "Retake" })).toBeDisabled();
    drawPane("");
    expect(screen.getByRole("button", { name: "Retake" })).toBeEnabled();
  });

  it("its row in Notifications keeps the IP shown's Check and Undo, as drawn", async () => {
    const user = userEvent.setup();
    mount();
    recordProof(5, null, "local");
    await user.click(bell());
    const row = within(screen.getByRole("dialog", { name: "Notifications" })).getByRole("listitem");
    expect(row.querySelector(".notice-row__text")).toHaveTextContent("local.txt captured to zzweb01, with a screenshot");
    expect(row.querySelector(".notice-row__icon")).toHaveClass("notice-row__icon--accent");
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Undo"]);
  });

  it("its row with the IP missing keeps the WarningCircle in --warn and Retake", async () => {
    const user = userEvent.setup();
    drawPane("inet 10.10.11.42/24");
    mount();
    recordProof(5, "10.10.11.42");
    await user.click(bell());
    const row = within(screen.getByRole("dialog", { name: "Notifications" })).getByRole("listitem");
    expect(row.querySelector(".notice-row__icon")).toHaveClass("notice-row__icon--warn");
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Retake"]);
    await user.click(within(row).getByRole("button", { name: "Retake" }));
    await waitFor(() => expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Undo"]));
  });
});
