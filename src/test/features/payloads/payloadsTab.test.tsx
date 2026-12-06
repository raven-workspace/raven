import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../../App";
import { setImported } from "../../../engines/library/store";
import { useArsenalStore } from "../../../features/arsenal/useArsenalStore";
import { useLastEngagementStore } from "../../../features/arsenal/useFillScope";
import { useLogEntryStore } from "../../../features/capture/useLogEntryStore";
import { resetNotesStore } from "../../../features/notes/useNotesStore";
import { usePaletteStore } from "../../../features/palette/usePaletteStore";
import { usePayloadsStore } from "../../../features/payloads/usePayloadsStore";
import { useEditorTabsStore } from "../../../features/workspace/useEditorTabsStore";
import { useTerminalPanelStore } from "../../../features/terminal/useTerminalPanelStore";
import { useTargetStore } from "../../../features/workspace/useTargetStore";
import { api } from "../../../lib/api";
import { makeQueryClient } from "../../../lib/queryClient";
import type { Engagement } from "../../../types/engagement";
import type { Host } from "../../../types/host";
import type { Service } from "../../../types/service";

vi.mock("../../../lib/api");
// The workspace shell, as `npm run tauri:overhaul` runs it.
vi.mock("../../../lib/shell", () => ({ WORKSPACE_SHELL: true, readWorkspaceShell: () => true }));
const m = vi.mocked(api, true);

// Synthetic fixtures only (RFC 5737 addresses, invented names).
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
const service = (id: string, hostId: string, port: number, nmapService: string, nmapVersion: string): Service => ({
  id, hostId, port, protocol: "tcp", state: "open", nmapService, nmapVersion,
  confirmedProduct: null, confirmedVersion: null, confirmedEntryId: null, verdict: null, createdAt: 1, updatedAt: 1,
});
const SERVICES = [service("s1", "h1", 80, "http", "Microsoft IIS httpd 10.0"), service("s2", "h2", 5432, "postgresql", "PostgreSQL DB 13.4")];

const nav: { to: NavigateFunction } = { to: () => undefined };
function GrabRouter() {
  const navigate = useNavigate();
  useEffect(() => {
    nav.to = navigate;
  });
  return null;
}

/** Opens the host page (which makes it the Target), then the Payloads tab on `generator`. */
async function openTab(hostId: string, generator = "shell") {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[`/e/e1/h/${hostId}`]}>
        <App />
        <GrabRouter />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Search commands, cards, this engagement, the Manual" });
  await screen.findByRole("tab", { name: "Next" });
  act(() => void nav.to(`/e/e1/payloads?generator=${generator}`));
  return within(await screen.findByRole("main", { name: "Payloads" }));
}
const read = () => within(screen.getByRole("complementary", { name: "Raven's read" }));
const parts = () => within(screen.getByRole("complementary", { name: "What each part does" }));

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

describe("Payloads tab (design spec §5.5)", () => {
  it("Shell: the Target is the title bar's, with no host picker; the picked fit's parts are the right column", async () => {
    const w = await openTab("h1");
    await w.findByRole("heading", { name: "PowerShell base64 (-e)" });
    // The Target's short name in code, its IP under it, and where it came from.
    const r = read();
    expect(r.getByText("zzweb01")).toHaveAttribute("title", "zzweb01.example.test");
    expect(r.getByText("198.51.100.21")).toBeInTheDocument();
    expect(r.getByText("Set by Target in the title bar")).toBeInTheDocument();
    expect(r.queryByRole("button", { name: /^Fill for host/ })).not.toBeInTheDocument();
    // What each part does, beside the steps, with no name line on Shell.
    const p = parts();
    expect(p.getByRole("heading", { name: "What each part does" })).toBeInTheDocument();
    expect(p.getByText("-nop")).toBeInTheDocument();
    expect(p.getByRole("heading", { name: "Inside the base64 script" })).toBeInTheDocument();
    expect(screen.getByRole("main", { name: "Payloads" }).querySelector(".payload-parts__for")).toBeNull();
    expect(w.getByRole("tabpanel", { name: "Shell" }).querySelector(".payload-parts--inline")).toBeNull();
    // Every block can go to the terminal.
    expect(w.getByRole("button", { name: "Send to terminal: payload" })).toBeInTheDocument();
    expect(w.getByRole("button", { name: "Send to terminal: listener" })).toBeInTheDocument();
  });

  it("msfvenom names the picked fit under the parts heading, and reads no paste context", async () => {
    const user = userEvent.setup();
    const w = await openTab("h1", "msfvenom");
    const fits = await w.findByRole("listbox", { name: "Fits" });
    const picked = within(fits).getAllByRole("option")[0]!;
    await user.click(picked);
    expect(parts().getByText(picked.getAttribute("title")!)).toHaveClass("payload-parts__for");
    expect(read().queryByText("Where you paste it")).not.toBeInTheDocument();
    for (const label of ["OS", "Callbacks", "Tools"]) expect(read().getByText(label, { selector: "span.read-item__label" })).toBeInTheDocument();
  });

  it("SQL injection: Engine in the read, Injection under its own label, and the parts follow the step in focus", async () => {
    const w = await openTab("h2", "sql");
    const sql = within(await w.findByRole("region", { name: "SQL injection" }));
    expect(read().getByRole("button", { name: "PostgreSQL" })).toHaveAttribute("aria-pressed", "true");
    expect(read().getByRole("heading", { name: "Injection" })).toHaveClass("read-group");
    // The first unfinished step until focus moves.
    expect(parts().getByText("1. Break the query")).toHaveClass("payload-parts__for");
    act(() => sql.getByRole("button", { name: "Copy Version" }).focus());
    expect(parts().getByText("6. Version")).toHaveClass("payload-parts__for");
    // The steps no longer fold their parts in under them.
    expect(sql.queryByRole("button", { name: "What each part does" })).not.toBeInTheDocument();
  });

  it("Transfer has no parts column; its File, Folder, LHOST and Port sit in the read", async () => {
    const w = await openTab("h1", "transfer");
    await w.findByRole("region", { name: "Transfer a file" });
    expect(screen.queryByRole("complementary", { name: "What each part does" })).not.toBeInTheDocument();
    expect(read().getByRole("heading", { name: "Transfer" })).toBeInTheDocument();
    for (const name of ["Folder", "LHOST"]) expect(read().getByRole("textbox", { name })).toBeInTheDocument();
    expect(w.queryByRole("heading", { name: "Transfer a file" })).not.toBeInTheDocument();
    expect(read().queryByRole("combobox", { name: "Target OS" })).not.toBeInTheDocument();
  });

  it("Transfer with no OS known shows the OS it builds for in the read; with one known, none", async () => {
    await openTab("h2", "transfer");
    expect(await read().findByRole("combobox", { name: "Target OS" })).toHaveTextContent("Windows");
    expect(read().getByText("Not known: pick one")).toBeInTheDocument();
  });

  it("Encode reads the Target only", async () => {
    await openTab("h1", "encode");
    await screen.findByRole("textbox", { name: "PowerShell command" });
    expect(read().getAllByText(/./, { selector: "span.read-item__label" }).map((l) => l.textContent)).toEqual(["Target"]);
  });
  it("Send holds back as Copy does: a Meterpreter payload past the exam's Metasploit lock waits for a second press", async () => {
    const send = vi.spyOn(useTerminalPanelStore.getState(), "sendToTerminal").mockResolvedValue();
    const exam = { ...E1, kind: "exam-sim" as const, msfHostId: "h2" };
    m.engagementGet.mockResolvedValue(exam);
    m.engagementsList.mockResolvedValue([exam]);
    const user = userEvent.setup();
    const w = await openTab("h1", "msfvenom");
    await user.click((await w.findByRole("listbox", { name: "Fits" })).querySelector<HTMLElement>("[role=option][title*='Meterpreter']")!);
    await user.click(w.getByRole("button", { name: "Send to terminal: payload" }));
    expect(send).not.toHaveBeenCalled();
    expect(w.getByText(/again to send anyway$/)).toBeInTheDocument();
    await user.click(w.getByRole("button", { name: "Send to terminal: payload" }));
    expect(send).toHaveBeenCalledOnce();
  });

  it("SQL injection's Send goes through Copy's guard: an unfilled token holds it once, saying Send, and a sent step counts as copied", async () => {
    const send = vi.spyOn(useTerminalPanelStore.getState(), "sendToTerminal").mockResolvedValue();
    const user = userEvent.setup();
    const w = await openTab("h2", "sql");
    const sql = within(await w.findByRole("region", { name: "SQL injection" }));
    // Break the query has nothing to fill: one press sends it, and the step folds as a copy would fold it.
    await user.click(sql.getByRole("button", { name: "Send to terminal: Break the query" }));
    expect(send).toHaveBeenCalledOnce();
    expect(sql.getByRole("button", { name: /^1\. Break the query/ })).toHaveAttribute("aria-expanded", "false");
    // Find the shown columns needs {COLUMNS}: held once, with a note that names Send.
    await user.click(sql.getByRole("button", { name: "Send to terminal: Find the shown columns" }));
    expect(send).toHaveBeenCalledOnce();
    expect(sql.getByText("{COLUMNS} not filled. Send again to send anyway")).toHaveClass("sql-payload__armed");
    await user.click(sql.getByRole("button", { name: "Send to terminal: Find the shown columns" }));
    expect(send).toHaveBeenCalledTimes(2);
  });
});
