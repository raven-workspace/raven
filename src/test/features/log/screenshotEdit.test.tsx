// A pane screenshot's Edit (design spec §2.3), on the checked in-browser fake (src/test/support/fakeStore.tsx): the
// toast's Edit opens the shot's host's own log tab ("Log: zzweb01", §2.7), the entry open, its edit open with focus in
// Caption, and Undo deletes the entry.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLogEntryStore } from "../../../features/capture/useLogEntryStore";
import { resetFirstOpens } from "../../../features/checklist/sync";
import { useNotificationStore } from "../../../features/workspace/useNotificationStore";
import { fake, renderApp, resetFake } from "../../support/fakeStore";

vi.mock("../../../lib/api", () => import("../../../audit/fakeApi"));
vi.mock("../../../lib/shell", () => ({ WORKSPACE_SHELL: true, readWorkspaceShell: () => true }));

/** A lab with zzweb01 (192.0.2.21) and a command and a pane screenshot logged on it. */
async function seed() {
  const eng = await fake.engagementCreate({ name: "Lab Shots", kind: "lab", scopeCidrs: ["192.0.2.0/24"] });
  const web = await fake.hostCreate(eng.id, { name: "zzweb01.lab.test", ip: "192.0.2.21" });
  const base = { ranOn: null, hostIds: [web.id], observations: null, returnedNothing: false, private: false };
  await fake.logCreate(eng.id, { ...base, title: "whoami", content: { kind: "note", text: "zz" } });
  const shot = await fake.logCreate(eng.id, {
    ...base,
    title: "Screenshot",
    content: { kind: "screenshot", attachmentId: "", caption: "", fileName: "192.0.2.21_info_shot.png" },
    attachment: { mime: "image/png", dataBase64: "iVBORw0KGgo=" },
  });
  return { eng, web, shot };
}

beforeEach(() => {
  localStorage.clear();
  useLogEntryStore.getState().reset();
  useNotificationStore.getState().reset();
  resetFirstOpens();
  resetFake();
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:shot"), revokeObjectURL: vi.fn() });
});

describe("a pane screenshot's Edit (design spec §2.3)", () => {
  it("opens its host's log tab, the entry open, and its edit with focus in Caption", async () => {
    const user = userEvent.setup();
    const { eng, web, shot } = await seed();
    renderApp(`/e/${eng.id}/h/${web.id}`);
    act(() => useNotificationStore.getState().notify({ kind: "screenshot", shot: { engagementId: eng.id, entryId: shot.id, hostIds: [web.id], problem: null } }));
    const toast = await waitFor(() => {
      const t = document.querySelector<HTMLElement>(".notice-toast");
      expect(t).toHaveTextContent("Screenshot saved to zzweb01");
      return t!;
    });

    await user.click(within(toast).getByRole("button", { name: "Edit" }));

    const dialog = await screen.findByRole("dialog", { name: "Edit entry" });
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Caption" })).toHaveFocus());
    // Behind the edit (hidden from assistive tech while it is open): the host's log tab, the entry open, the other shut.
    const log = screen.getByRole("region", { name: "Log", hidden: true });
    expect(screen.getByRole("tab", { name: "Log: zzweb01", selected: true, hidden: true })).toBeInTheDocument();
    expect(within(log).queryByRole("combobox", { name: "Host", hidden: true })).toBeNull();
    expect(within(log).getByRole("button", { name: /Screenshot/, expanded: true, hidden: true })).toBeInTheDocument();
    expect(within(log).getByRole("button", { name: /whoami/, expanded: false, hidden: true })).toBeInTheDocument();

    // Saved with a caption, the edit goes; the Edit button opens the next one in Title, as it always has.
    await user.type(within(dialog).getByRole("textbox", { name: "Caption" }), "sudo -l on web");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit entry" })).toBeNull());
    expect((await fake.logList(eng.id)).find((e) => e.id === shot.id)?.content).toMatchObject({ caption: "sudo -l on web" });
    await user.click(within(log).getByRole("button", { name: "Edit" }));
    const again = await screen.findByRole("dialog", { name: "Edit entry" });
    await waitFor(() => expect(within(again).getByRole("textbox", { name: "Title" })).toHaveFocus());
  });

  it("opens the edit once: the row shown again after a filter hid it opens no edit", async () => {
    const user = userEvent.setup();
    const { eng, web, shot } = await seed();
    renderApp(`/e/${eng.id}/h/${web.id}`);
    act(() => useNotificationStore.getState().notify({ kind: "screenshot", shot: { engagementId: eng.id, entryId: shot.id, hostIds: [web.id], problem: null } }));
    const edit = await waitFor(() => within(document.querySelector<HTMLElement>(".notice-toast")!).getByRole("button", { name: "Edit" }));
    await user.click(edit);
    const dialog = await screen.findByRole("dialog", { name: "Edit entry" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Kind: Other hides the screenshot; All brings its row back, remounted.
    const log = screen.getByRole("region", { name: "Log" });
    for (const kind of ["Other", "All"]) {
      await user.click(within(log).getByRole("combobox", { name: "Kind" }));
      await user.click(await screen.findByRole("option", { name: kind }));
    }
    expect(within(log).getByRole("button", { name: /Screenshot/ })).toBeInTheDocument();
    await act(async () => {});
    expect(screen.queryByRole("dialog", { name: "Edit entry" })).toBeNull();
  });

  it("Undo deletes the entry", async () => {
    const user = userEvent.setup();
    const { eng, web, shot } = await seed();
    renderApp(`/e/${eng.id}/h/${web.id}`);
    act(() => useNotificationStore.getState().notify({ kind: "screenshot", shot: { engagementId: eng.id, entryId: shot.id, hostIds: [web.id], problem: null } }));
    const undo = await waitFor(() => within(document.querySelector<HTMLElement>(".notice-toast")!).getByRole("button", { name: "Undo" }));
    await user.click(undo);
    await waitFor(async () => expect((await fake.logList(eng.id)).map((e) => e.id)).not.toContain(shot.id));
    await waitFor(() => expect(document.querySelector(".notice-toast")).toBeNull());
  });
});
