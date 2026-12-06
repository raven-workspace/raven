import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../../App";
import type { FieldManualSnapshot } from "../../../engines/fieldManual/merge";
import { setImported } from "../../../engines/library/store";
import { parseNote } from "../../../engines/manual";
import { useArsenalStore } from "../../../features/arsenal/useArsenalStore";
import { useLastEngagementStore } from "../../../features/arsenal/useFillScope";
import { logCommand } from "../../../features/capture/logCommand";
import { useLogEntryStore } from "../../../features/capture/useLogEntryStore";
import { useManualStatus } from "../../../features/manual/useManualStatus";
import { useManualStore } from "../../../features/manual/useManualStore";
import { resetNotesStore } from "../../../features/notes/useNotesStore";
import { usePaletteStore } from "../../../features/palette/usePaletteStore";
import { usePayloadsStore } from "../../../features/payloads/usePayloadsStore";
import { useEditorTabsStore } from "../../../features/workspace/useEditorTabsStore";
import { useTargetStore } from "../../../features/workspace/useTargetStore";
import { api } from "../../../lib/api";
import { makeQueryClient } from "../../../lib/queryClient";
import type { Engagement } from "../../../types/engagement";
import type { Host } from "../../../types/host";
import type { Service } from "../../../types/service";

vi.mock("../../../lib/api");
vi.mock("../../../features/capture/logCommand", () => ({ logCommand: vi.fn() }));
// The workspace shell, as `npm run tauri:overhaul` runs it.
vi.mock("../../../lib/shell", () => ({ WORKSPACE_SHELL: true, readWorkspaceShell: () => true }));
const m = vi.mocked(api, true);

// Synthetic fixtures only (RFC 5737 addresses, invented names and an invented note).
const TOOL = parseNote("03-Tools/Aa Tool.md", "# Aa Tool\n## Usage\n```bash title:\"Kali\"\nzzscan -t {TARGET_IP}\n```\n")!;
const E1: Engagement = {
  id: "e1", name: "Lab Zz", kind: "lab", client: null, subLabel: null, scopeCidrs: ["198.51.100.0/24"],
  domain: null, startsAt: null, endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active",
  createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const host = (id: string, name: string, ip: string): Host => ({
  id, engagementId: "e1", name, ip, os: null, boardColumn: "information-gathering", boardManual: false,
  dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: "none", createdAt: 1, updatedAt: 1,
});
const IIS = host("h1", "zzweb01.example.test", "198.51.100.21");
const PG = host("h2", "zzdb02", "198.51.100.22");
const SERVICES: Service[] = [];

const nav: { to: NavigateFunction } = { to: () => undefined };
function GrabRouter() {
  const navigate = useNavigate();
  useEffect(() => {
    nav.to = navigate;
  });
  return null;
}

/** Opens `from` (a host page makes its host the Target), then the Manual tab on the tool note. */
async function openTab(from: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[from]}>
        <App />
        <GrabRouter />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Search commands, cards, this engagement, the Manual" });
  act(() => void nav.to(`/e/e1/manual/${encodeURIComponent(TOOL.id)}`));
  await screen.findByRole("article", { name: "Aa Tool" });
  return within(screen.getByRole("main", { name: "Manual" }));
}
const fillsRow = () => document.querySelector<HTMLElement>("[data-host-row]")!;
const pre = (text: string) => screen.findByText((_, el) => el?.tagName === "PRE" && el.textContent === text);

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  useEditorTabsStore.getState().reset();
  useTargetStore.getState().reset();
  useLogEntryStore.getState().reset();
  usePaletteStore.getState().close();
  useLastEngagementStore.setState({ engagementId: null, hostId: null });
  useArsenalStore.setState({ open: false, cardId: null, blockId: null, solo: null, lastRead: null });
  usePayloadsStore.setState({ open: false, generator: "shell", overrides: {}, lhost: null, listenerPick: {} });
  resetNotesStore();
  setImported({ commands: [], cards: [] });
  useManualStore.setState({ place: null, history: [] });
  useManualStatus.getState().clear();
  m.fieldManualLoad.mockResolvedValue({
    importedAt: 1, cards: [], overlay: {}, added: [], playbook: [], toolkit: [], report: {} as FieldManualSnapshot["report"], notes: [TOOL],
  });
  m.fieldManualLatestMtime.mockResolvedValue(null);
  m.settingsGet.mockResolvedValue({
    autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "192.0.2.10", listenerPort: "4444", kaliUser: "kali",
    windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [],
  });
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.engagementGet.mockResolvedValue(E1);
  m.engagementsList.mockResolvedValue([E1]);
  m.engagementsProgress.mockResolvedValue({});
  m.hostsList.mockResolvedValue([IIS, PG]);
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  m.servicesList.mockImplementation(async (hostId) => SERVICES.filter((s) => s.hostId === hostId));
  m.servicesListEngagement.mockResolvedValue(SERVICES);
  m.logList.mockResolvedValue([]);
  m.tunnelsList.mockResolvedValue([]);
  m.hopsList.mockResolvedValue([]);
  m.subnetsList.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.checklistPut.mockResolvedValue([]);
  m.credentialsList.mockResolvedValue([]);
  m.credAttemptsList.mockResolvedValue([]);
  m.usernamesList.mockResolvedValue([]);
  m.accessGrantsList.mockResolvedValue([]);
  m.payloadBuildsList.mockResolvedValue([]);
  m.findingsList.mockResolvedValue([]);
  m.notesList.mockResolvedValue([]);
  m.notesGet.mockImplementation(async (engagementId, hostId) => ({
    ownerId: hostId ?? engagementId, engagementId, hostId, body: "", private: false, createdAt: 1, updatedAt: 1,
  }));
  m.ruledOutList.mockResolvedValue([]);
});

afterEach(() => vi.restoreAllMocks());

describe("Manual tab: the Fills row follows Target (design spec §5.3)", () => {
  it("fills for Target: \"Fills for\", its short name and IP, and no host picker", async () => {
    const w = await openTab("/e/e1/h/h1");
    const row = within(fillsRow());
    expect(row.getByText("Fills for")).toHaveClass("manual-page__fills");
    expect(await row.findByText("zzweb01")).toHaveAttribute("title", "zzweb01.example.test");
    expect(row.getByText("198.51.100.21")).toHaveClass("manual-page__host-ip");
    expect(w.queryByRole("button", { name: /^Fill for host/ })).toBeNull();
    expect(await pre("zzscan -t 198.51.100.21")).toBeInTheDocument();
  });

  it("changing Target refills the note, and ⌘↵ logs to the new Target", async () => {
    const user = userEvent.setup();
    await openTab("/e/e1/h/h1");
    await pre("zzscan -t 198.51.100.21");
    act(() => useTargetStore.getState().pick("e1", "h2"));
    expect(await pre("zzscan -t 198.51.100.22")).toBeInTheDocument();
    expect(within(fillsRow()).getByText("zzdb02")).toBeInTheDocument();
    const group = await screen.findByRole("group", { name: "Note command: Usage: zzscan -t {TARGET_IP}" });
    act(() => group.focus());
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(logCommand).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      engagementId: "e1", host: expect.objectContaining({ id: "h2" }), command: "zzscan -t 198.51.100.22",
    })));
  });

  it("with no Target: \"Fills for\" then \"No host\", and ⌘↵ copies without logging", async () => {
    const user = userEvent.setup();
    await openTab("/e/e1");
    const row = within(fillsRow());
    expect(row.getByText("Fills for")).toBeInTheDocument();
    expect(row.getByText("No host")).toHaveClass("manual-page__no-host");
    expect(screen.queryByTestId("manual-host-ip")).toBeNull();
    const group = await screen.findByRole("group", { name: "Note command: Usage: zzscan -t {TARGET_IP}" });
    act(() => group.focus());
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(useManualStatus.getState().text).not.toBeNull());
    expect(logCommand).not.toHaveBeenCalled();
  });

  it("⌥H opens no host picker: Target is changed in the chrome bar", async () => {
    await openTab("/e/e1/h/h1");
    await pre("zzscan -t 198.51.100.21");
    act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "˙", code: "KeyH", altKey: true, bubbles: true })));
    expect(screen.queryByRole("listbox", { name: "Fill for host" })).toBeNull();
  });
});
