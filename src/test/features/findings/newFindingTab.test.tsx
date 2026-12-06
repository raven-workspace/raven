import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../../App";
import { setImported } from "../../../engines/library/store";
import { useLogEntryStore } from "../../../features/capture/useLogEntryStore";
import { useFindingDraftStore } from "../../../features/findings/useFindingDraftStore";
import { resetNotesStore } from "../../../features/notes/useNotesStore";
import { useEditorTabsStore } from "../../../features/workspace/useEditorTabsStore";
import { useExplorerStore } from "../../../features/workspace/useExplorerStore";
import { useTargetStore } from "../../../features/workspace/useTargetStore";
import { api } from "../../../lib/api";
import { makeQueryClient } from "../../../lib/queryClient";
import type { Engagement } from "../../../types/engagement";
import type { Host } from "../../../types/host";
import type { Finding } from "../../../types/findings";
import { filed } from "../capture/filed";

/** The tags in the form's Affected hosts combobox, by name. */
const affectedTags = (form: HTMLElement) =>
  [...within(form).getByRole("combobox", { name: "Affected hosts" }).querySelectorAll(".hosts-combobox__tag")].map((t) => t.textContent);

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
const WEB = host("h1", "zzweb01", "198.51.100.21");
const DB = host("h2", "zzdb02", "198.51.100.22");

const nav: { to: NavigateFunction; path: string } = { to: () => undefined, path: "" };
function GrabRouter() {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    nav.to = navigate;
    nav.path = `${location.pathname}${location.search}`;
  });
  return null;
}

async function mount(path: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <App />
        <GrabRouter />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Search commands, cards, this engagement, the Manual" });
}

const tablist = () => screen.findByRole("tablist", { name: "Open editors" });
async function tabs(): Promise<string[]> {
  return within(await tablist()).getAllByRole("tab").map((t) => (t.getAttribute("aria-selected") === "true" ? `[${t.textContent}]` : t.textContent ?? ""));
}
const form = () => screen.findByRole("form", { name: "New finding" });
const explorer = () => within(screen.getByRole("complementary", { name: "Explorer" }));
async function addFinding(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await explorer().findByRole("button", { name: "Add" }));
  await user.click(screen.getByRole("menuitem", { name: /^Finding/ }));
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  useEditorTabsStore.getState().reset();
  useTargetStore.getState().reset();
  useExplorerStore.getState().reset();
  useLogEntryStore.getState().reset();
  useFindingDraftStore.getState().clearAll();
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
  m.hostsList.mockResolvedValue([WEB, DB]);
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  m.servicesList.mockResolvedValue([]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.logList.mockResolvedValue([]);
  m.tunnelsList.mockResolvedValue([]);
  m.hopsList.mockResolvedValue([]);
  m.subnetsList.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.checklistPut.mockResolvedValue([]);
  m.checklistApplyEntryTicks.mockResolvedValue([]);
  m.credentialsList.mockResolvedValue([]);
  m.credAttemptsList.mockResolvedValue([]);
  m.usernamesList.mockResolvedValue([]);
  m.accessGrantsList.mockResolvedValue([]);
  m.payloadBuildsList.mockResolvedValue([]);
  m.findingsList.mockResolvedValue([]);
  m.notesList.mockResolvedValue([]);
  m.ruledOutList.mockResolvedValue([]);
  m.extractionFile.mockResolvedValue(filed());
  m.findingCreate.mockImplementation(async (_e, input) => ({
    engagementId: "e1", severity: null, cvssVector: null, cvssScore: null, status: "draft", description: "", impact: "",
    remediation: "", exploitNotes: "", lessons: "", refs: [], hostIds: [], serviceIds: [], stepEntryIds: [],
    createdAt: 1, updatedAt: 1, ...input, id: "f9", title: input.title,
  }) as Finding);
});

describe("a new finding's tab, from the Explorer's Add menu (design §1.4, §5.1)", () => {
  it("opens last in the strip, labelled New finding, with the Target host affected", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await addFinding(user);
    expect(nav.path).toBe("/e/e1/new-finding/h1");
    await waitFor(async () => expect(await tabs()).toEqual(["zzweb01", "[New finding]"]));
    expect(affectedTags(await form())).toEqual(["zzweb01"]);
  });

  it("from the Board, the engagement's: no host affected", async () => {
    const user = userEvent.setup();
    useTargetStore.getState().pick("e1", "h1");
    await mount("/e/e1");
    await addFinding(user);
    expect(nav.path).toBe("/e/e1/new-finding");
    await waitFor(async () => expect(await tabs()).toEqual(["Board", "[New finding]"]));
    expect(affectedTags(await form())).toEqual([]);
  });

  it("saving files the finding and closes the tab", async () => {
    const user = userEvent.setup();
    await mount("/e/e1/h/h1");
    await addFinding(user);
    await user.type(within(await form()).getByLabelText("Title"), "Weak share permissions");
    await user.click(within(await form()).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(m.findingCreate).toHaveBeenCalledWith("e1", expect.objectContaining({ title: "Weak share permissions", hostIds: ["h1"] })));
    await waitFor(async () => expect(await tabs()).toEqual(["[zzweb01]"]));
    expect(nav.path).toBe("/e/e1/h/h1");
  });
});
