import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LARGE_NOTE, SESSION_POLL_MS, SESSIONS_NOTE } from "../features/engagements/CloseOutDialog/CloseOutDialog";
import { Dashboard } from "../features/engagements/Dashboard/Dashboard";
import { StoredFiles } from "../features/engagements/StoredFiles/StoredFiles";
import { formatSize, sessionState } from "../features/engagements/format";
import { api } from "../lib/api";
import type { CloseOutFolder, CloseOutPlan, Engagement, OpenSession, StoredFile } from "../types/engagement";
import { RavenError } from "../types/errors";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const ENGAGEMENT: Engagement = {
  id: "e1", name: "Forge", kind: "lab", client: null, subLabel: null, scopeCidrs: [], domain: null, startsAt: null,
  endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active", createdAt: 1, updatedAt: 1, lastActivityAt: null,
  lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const ARCHIVED: Engagement = { ...ENGAGEMENT, status: "archived", updatedAt: 2 };
const FOLDER: CloseOutFolder = {
  path: "/Users/op/Raven.noindex/forge", display: "~/Raven.noindex/forge", files: 6, bytes: 3 * 1024 * 1024 + 300 * 1024,
  large: false, skipped: [], alreadyStored: [],
};
const ZSH: OpenSession = { id: "s1", hostName: null, shell: "/bin/zsh", runningSecs: null };
const RESPONDER: OpenSession = { id: "s2", hostName: "dc01", shell: "/bin/zsh", runningSecs: 72 * 60 + 5 };
const plan = (folder: Partial<CloseOutFolder> | null, openSessions: OpenSession[] = []): CloseOutPlan => ({
  folder: folder && { ...FOLDER, ...folder }, openSessions,
});

/** The Engagements view, the only place Archive lives (design §4.9), listing `e`. */
function mount(e: Engagement = ENGAGEMENT) {
  m.engagementsList.mockResolvedValue([e]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/"]}>
        <Dashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Picks `item` (Archive or Unarchive) from the engagement's actions menu, and gives back the menu's button. */
async function pick(user: ReturnType<typeof userEvent.setup>, item: "Archive" | "Unarchive" = "Archive") {
  const button = await screen.findByRole("button", { name: "Actions for Forge" });
  await user.click(button);
  await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: item }));
  return button;
}

async function archive(user: ReturnType<typeof userEvent.setup>) {
  return pick(user, "Archive");
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.resetAllMocks();
  m.engagementSetStatus.mockResolvedValue(ARCHIVED);
  m.engagementFilesList.mockResolvedValue([]);
  m.engagementsProgress.mockResolvedValue({});
});

describe("engagement close-out (RAV-119)", () => {
  it("archives at once when the engagement folder is missing or empty", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(plan(null));
    mount();
    await archive(user);
    await waitFor(() => expect(m.engagementSetStatus).toHaveBeenCalledWith("e1", "archived"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers to move the folder's files: Move and delete stores them and archives", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(plan({}));
    m.engagementCloseOut.mockResolvedValue({ engagement: ARCHIVED, stored: 6, bytes: FOLDER.bytes, folderError: null });
    mount();
    await archive(user);
    const dialog = await screen.findByRole("dialog", { name: "Archive Forge" });
    expect(within(dialog).getByText("Move 6 files (3.3 MB) into the vault and delete the folder?")).toBeInTheDocument();
    expect(within(dialog).getByText("~/Raven.noindex/forge")).toBeInTheDocument();
    expect(within(dialog).queryByText(LARGE_NOTE)).not.toBeInTheDocument();
    // Focus starts on Cancel, never on the destructive action.
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Move and delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(m.engagementCloseOut).toHaveBeenCalledWith("e1");
    expect(m.engagementSetStatus).not.toHaveBeenCalled();
  });

  it("Keep the folder archives and moves nothing; Cancel does neither", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(plan({}));
    mount();
    const button = await archive(user);
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(m.engagementSetStatus).not.toHaveBeenCalled();
    // Cancel left the engagement where it was: focus is back on its actions button.
    await waitFor(() => expect(button).toHaveFocus());

    await archive(user);
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Keep the folder" }));
    await waitFor(() => expect(m.engagementSetStatus).toHaveBeenCalledWith("e1", "archived"));
    expect(m.engagementCloseOut).not.toHaveBeenCalled();
  });

  it("lists the open sessions that block Move and delete, by name and state, after What won't move", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(
      plan({ skipped: [{ path: "captures/smb.pcap", size: 256 * 1024 * 1024, reason: "tooLarge" }] }, [ZSH, RESPONDER]),
    );
    mount();
    await archive(user);
    const dialog = await screen.findByRole("dialog");
    const status = within(dialog).getByRole("status");
    expect(status).toHaveTextContent(`Close the engagement's 2 open terminal sessions first. ${SESSIONS_NOTE}`);
    const rows = within(within(status).getByRole("list", { name: "Open sessions" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["zshidle", "dc01running, 1h 12m"]);
    // The last block of the body, after What won't move.
    const skipped = within(dialog).getByRole("region", { name: "Won't be moved" });
    expect(skipped.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Move and delete" })).toBeDisabled();
  });

  it("an open session blocks Move and delete until it's closed", async () => {
    // The 2s polls run on fake time, so the test never waits on the clock (real time still moves for user events).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    m.engagementCloseOutPlan
      .mockResolvedValueOnce(plan({}, [ZSH, RESPONDER]))
      .mockResolvedValueOnce(plan({}, [RESPONDER]))
      .mockResolvedValue(plan({}));
    mount();
    await archive(user);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    // Looked at again 2 seconds on: one closed, one left, and the sentence counts it.
    await act(() => vi.advanceTimersByTimeAsync(SESSION_POLL_MS));
    await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent(`Close the engagement's open terminal session first. ${SESSIONS_NOTE}`));
    expect(within(dialog).getAllByRole("listitem").map((r) => r.textContent)).toEqual(["dc01running, 1h 12m"]);
    expect(within(dialog).getByRole("button", { name: "Move and delete" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Keep the folder" })).toBeEnabled();
    // The prompt looks again while a session is open; once it's closed, the move is offered.
    await act(() => vi.advanceTimersByTimeAsync(SESSION_POLL_MS));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Move and delete" })).toBeEnabled());
    expect(m.engagementCloseOutPlan).toHaveBeenCalledTimes(3);
    expect(within(dialog).queryByRole("status")).not.toBeInTheDocument();
  });

  it("lists what won't move, warns over 1 GB, and refuses while a path is already stored", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(
      plan({
        bytes: 1.5 * 1024 ** 3, large: true, alreadyStored: ["nmap.txt"],
        skipped: [{ path: "captures/smb.pcap", size: 256 * 1024 * 1024, reason: "tooLarge" }, { path: "agent.sock", size: 0, reason: "notAFile" }],
      }),
    );
    mount();
    await archive(user);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(LARGE_NOTE)).toBeInTheDocument();
    const skipped = within(dialog).getByRole("region", { name: "Won't be moved" });
    expect(within(skipped).getByText("captures/smb.pcap")).toBeInTheDocument();
    expect(within(skipped).getByText("256 MB, over 200 MB")).toBeInTheDocument();
    expect(within(skipped).getByText("not a file")).toBeInTheDocument();
    expect(within(within(dialog).getByRole("region", { name: "Already stored" })).getByText("nmap.txt")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Move and delete" })).toBeDisabled();
  });

  it("a failed move keeps the prompt open and says what failed", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(plan({}));
    m.engagementCloseOut.mockRejectedValue(
      new RavenError("io", "Raven couldn't copy it into the vault: loot/a.txt (Permission denied). Nothing was moved or deleted."),
    );
    mount();
    await archive(user);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Move and delete" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("loot/a.txt (Permission denied). Nothing was moved or deleted.");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("says so when the files are stored but the folder couldn't be deleted", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(plan({}));
    const folderError = "Every file is in the vault, but Raven couldn't delete /Users/op/Raven.noindex/forge: busy";
    m.engagementCloseOut.mockResolvedValue({ engagement: ARCHIVED, stored: 6, bytes: 1, folderError });
    mount();
    await archive(user);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Move and delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(folderError);
  });

  it("says why when the close-out plan can't be read, and archives nothing", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockRejectedValue(new RavenError("io", "Raven couldn't read the engagement folder."));
    mount();
    const button = await archive(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("Raven couldn't read the engagement folder.");
    expect(m.engagementSetStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("a failed archive or unarchive says why and gives focus back to the actions button", async () => {
    const user = userEvent.setup();
    m.engagementCloseOutPlan.mockResolvedValue(plan(null));
    m.engagementSetStatus.mockRejectedValue(new RavenError("io", "Raven couldn't save the engagement."));
    mount();
    let button = await archive(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("Raven couldn't save the engagement.");
    await waitFor(() => expect(button).toHaveFocus());
    cleanup();

    mount(ARCHIVED);
    button = await pick(user, "Unarchive");
    expect(await screen.findByRole("alert")).toHaveTextContent("Raven couldn't save the engagement.");
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("unarchiving never asks", async () => {
    const user = userEvent.setup();
    m.engagementSetStatus.mockResolvedValue(ENGAGEMENT);
    mount(ARCHIVED);
    await pick(user, "Unarchive");
    await waitFor(() => expect(m.engagementSetStatus).toHaveBeenCalledWith("e1", "active"));
    expect(m.engagementCloseOutPlan).not.toHaveBeenCalled();
  });
});

describe("stored files (RAV-119)", () => {
  const FILES: StoredFile[] = [
    { id: "f1", path: "loot/linpeas.txt", kind: "file", size: 412_660, linkTarget: null, storedAt: 1 },
    { id: "f2", path: "wordlist", kind: "symlink", size: 0, linkTarget: "/usr/share/wordlists/rockyou.txt", storedAt: 1 },
  ];

  function mountList() {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StoredFiles engagementId="e1" />
      </QueryClientProvider>,
    );
  }

  it("renders nothing while the engagement has none", async () => {
    mountList();
    await waitFor(() => expect(m.engagementFilesList).toHaveBeenCalledWith("e1"));
    expect(screen.queryByRole("group", { name: "Stored files" })).not.toBeInTheDocument();
  });

  it("lists each file and exports one, or all, to a folder the owner picks", async () => {
    const user = userEvent.setup();
    m.engagementFilesList.mockResolvedValue(FILES);
    m.pickFolder.mockResolvedValue("/Users/op/Desktop");
    m.engagementFilesExport.mockResolvedValueOnce({ path: "/Users/op/Desktop/linpeas.txt", written: 1, skipped: [] });
    mountList();
    const group = await screen.findByRole("group", { name: "Stored files" });
    expect(within(group).getByText("2 files, 403 KB")).toBeInTheDocument();
    expect(within(group).getByText("link to /usr/share/wordlists/rockyou.txt")).toBeInTheDocument();

    await user.click(within(group).getByRole("button", { name: "Export loot/linpeas.txt" }));
    expect(await within(group).findByRole("status")).toHaveTextContent("Exported 1 file to /Users/op/Desktop/linpeas.txt");
    expect(m.engagementFilesExport).toHaveBeenCalledWith("e1", ["f1"], "/Users/op/Desktop");

    m.engagementFilesExport.mockResolvedValueOnce({ path: "/Users/op/Desktop/forge", written: 2, skipped: [] });
    await user.click(within(group).getByRole("button", { name: "Export all…" }));
    expect(await within(group).findByText("Exported 2 files to /Users/op/Desktop/forge")).toBeInTheDocument();
    expect(m.engagementFilesExport).toHaveBeenLastCalledWith("e1", null, "/Users/op/Desktop");
  });

  it("names what Export all skipped and why, and says each can be exported on its own", async () => {
    const user = userEvent.setup();
    m.engagementFilesList.mockResolvedValue(FILES);
    m.pickFolder.mockResolvedValue("/Users/op/Desktop");
    m.engagementFilesExport.mockResolvedValueOnce({
      path: "/Users/op/Desktop/forge", written: 1, skipped: [{ path: "loot/x", blockedBy: "symlink" }],
    });
    mountList();
    const group = await screen.findByRole("group", { name: "Stored files" });
    await user.click(within(group).getByRole("button", { name: "Export all…" }));
    expect(await within(group).findByRole("alert")).toHaveTextContent(
      "Exported 1 file to /Users/op/Desktop/forge. Skipped loot/x (a folder above it is a symlink). Export it on its own to get it.",
    );

    // A file where a folder should be is named as a file; several get "each one".
    m.engagementFilesExport.mockResolvedValueOnce({
      path: "/Users/op/Desktop/forge-2", written: 1,
      skipped: [{ path: "loot/x", blockedBy: "symlink" }, { path: "notes/a.txt", blockedBy: "file" }],
    });
    await user.click(within(group).getByRole("button", { name: "Export all…" }));
    await waitFor(() =>
      expect(within(group).getByRole("alert")).toHaveTextContent(
        "Exported 1 file to /Users/op/Desktop/forge-2. Skipped loot/x (a folder above it is a symlink), notes/a.txt (a folder above it is a file). Export each one on its own to get it.",
      ),
    );
  });

  it("does nothing when the picker is cancelled, and says why an export failed", async () => {
    const user = userEvent.setup();
    m.engagementFilesList.mockResolvedValue(FILES);
    m.pickFolder.mockResolvedValueOnce(null);
    mountList();
    const group = await screen.findByRole("group", { name: "Stored files" });
    await user.click(within(group).getByRole("button", { name: "Export all…" }));
    expect(m.engagementFilesExport).not.toHaveBeenCalled();

    m.pickFolder.mockResolvedValue("/Users/op/Desktop");
    m.engagementFilesExport.mockRejectedValue(new RavenError("conflict", "/Users/op/Desktop/linpeas.txt already exists, so nothing was exported."));
    await user.click(within(group).getByRole("button", { name: "Export loot/linpeas.txt" }));
    expect(await within(group).findByRole("alert")).toHaveTextContent("already exists, so nothing was exported.");
  });
});

describe("sessionState", () => {
  it("reads idle at a prompt, or how long the command has run", () => {
    expect([null, 0, 45, 60, 12 * 60 + 59, 3600, 72 * 60 + 5].map(sessionState)).toEqual([
      "idle", "running, 0s", "running, 45s", "running, 1m", "running, 12m", "running, 1h 0m", "running, 1h 12m",
    ]);
  });
});

describe("formatSize", () => {
  it("reads as Finder's binary sizes", () => {
    expect([0, 512, 2048, 412_660, 3.3 * 1024 ** 2, 1.5 * 1024 ** 3].map(formatSize)).toEqual(["0 B", "512 B", "2.0 KB", "403 KB", "3.3 MB", "1.5 GB"]);
  });
});
