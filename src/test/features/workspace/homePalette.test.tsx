import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../../App";
import { AUDIT_NOTE_SOURCES } from "../../../audit/fixtures";
import type { FieldManualSnapshot } from "../../../engines/fieldManual/merge";
import { setImported } from "../../../engines/library/store";
import type { LibraryCommand } from "../../../engines/library/types";
import { parseNote, type ManualNote } from "../../../engines/manual";
import { usePaletteStore } from "../../../features/palette/usePaletteStore";
import { api } from "../../../lib/api";
import { makeQueryClient } from "../../../lib/queryClient";
import type { Engagement } from "../../../types/engagement";

vi.mock("../../../lib/api");
// The workspace shell, as `npm run tauri:overhaul` runs it.
vi.mock("../../../lib/shell", () => ({ WORKSPACE_SHELL: true, readWorkspaceShell: () => true }));
const m = vi.mocked(api, true);

// Synthetic fixtures only: an invented engagement, commands and the audit's invented lookup note.
const E1: Engagement = {
  id: "e1", name: "Lab Zz", kind: "lab", client: null, subLabel: null, scopeCidrs: ["198.51.100.0/24"],
  domain: null, startsAt: null, endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active",
  createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const PROBE: LibraryCommand = {
  id: "zz-probe", title: "Zzprobe the target", tool: "zzprobe", template: "zzprobe {TARGET_IP}", os: "any", runFrom: "attacker",
  goals: [], source: "raven",
};
const many = (n: number): LibraryCommand[] =>
  Array.from({ length: n }, (_, i) => ({ ...PROBE, id: `zz-many-${i}`, title: `Zzmany ${String(i).padStart(2, "0")}`, template: `zzmany${i}` }));
const LOOKUP: ManualNote = AUDIT_NOTE_SOURCES.flatMap(([p, t]) => (p.includes("Zz-Error-Lookup") ? [parseNote(p, t)!] : []))[0]!;
const snapshot: FieldManualSnapshot = {
  importedAt: 1, cards: [], overlay: {}, added: [], playbook: [], toolkit: [], report: {} as FieldManualSnapshot["report"], notes: [LOOKUP],
};

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}
const where = () => screen.getByTestId("where").textContent;

async function searchAtHome(query: string) {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={["/"]}>
        <App />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("main", { name: "Engagements" });
  await user.keyboard("{Meta>}k{/Meta}");
  await user.type(await screen.findByRole("combobox", { name: "Search" }), query);
  return user;
}
const results = () => screen.getByRole("listbox", { name: "Results" });

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn() as unknown as Element["scrollIntoView"];
  usePaletteStore.getState().close();
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.engagementsList.mockResolvedValue([E1]);
  m.engagementsProgress.mockResolvedValue({});
  m.engagementGet.mockResolvedValue(E1);
  m.hostsList.mockResolvedValue([]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.logList.mockResolvedValue([]);
  m.credentialsList.mockResolvedValue([]);
  m.fieldManualLoad.mockResolvedValue(snapshot);
  m.fieldManualLatestMtime.mockResolvedValue(null);
  m.payloadBuildsList.mockResolvedValue([]);
});
afterEach(() => {
  setImported({ commands: [], cards: [] });
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

// With no engagement open the Manual and the Arsenal have nowhere to open (owner, 2026-12-02; design §4.1): their hits
// close the palette and leave the Engagements view in place, never the full pages. What ⌘K offers here is RAV-279.
describe("⌘K on the Engagements view (workspace shell)", () => {
  it("a Manual note hit doesn't open the full-page Manual", async () => {
    const user = await searchAtHome("STATUS_ZZ_EXPIRED");
    const manual = await within(results()).findByRole("group", { name: "Manual" });
    await user.click(within(manual).getAllByRole("option")[0]!);
    if (screen.queryByRole("dialog", { name: "Search" })) await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "Search" })).not.toBeInTheDocument();
    expect(where()).toBe("/");
    expect(screen.getByRole("main", { name: "Engagements" })).toBeInTheDocument();
  });

  it("→ on a lookup command doesn't open its note", async () => {
    const user = await searchAtHome("STATUS_ZZ_EXPIRED");
    await within(results()).findByRole("group", { name: /^STATUS_ZZ_EXPIRED/ });
    await user.keyboard("{ArrowRight}");
    expect(screen.queryByRole("dialog", { name: "Search" })).not.toBeInTheDocument();
    expect(where()).toBe("/");
  });

  it("More in Arsenal doesn't open the full-page Arsenal", async () => {
    // The Field Manual load never answers, so it never replaces the commands imported here.
    m.fieldManualLoad.mockReturnValue(new Promise(() => undefined));
    setImported({ commands: many(40), cards: [] });
    const user = await searchAtHome("zzmany");
    const options = await within(results()).findAllByRole("option");
    expect(options.at(-1)).toHaveTextContent("10 more, open in the Arsenal");
    await user.click(options.at(-1)!);
    if (screen.queryByRole("dialog", { name: "Search" })) await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "Search" })).not.toBeInTheDocument();
    expect(where()).toBe("/");
  });
});

describe("⌘K drops from the chrome bar's search field (design §6.3)", () => {
  const FIELD = { top: 3, bottom: 35, left: 400, right: 693, width: 293, height: 32, x: 400, y: 3, toJSON: () => ({}) } as DOMRect;

  it("takes the field's top and right edges and its width, with no header; Esc gives the field back", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={["/"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole("main", { name: "Engagements" });
    const field = screen.getByRole("button", { name: "Search commands, cards, this engagement, the Manual" });
    expect(field).toHaveAttribute("data-palette-anchor");
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue(FIELD);
    await user.click(field);
    const dlg = await screen.findByRole("dialog", { name: "Search" });
    expect(dlg).toHaveClass("palette--dropped");
    expect(dlg.style.getPropertyValue("--palette-top")).toBe("3px");
    expect(dlg.style.getPropertyValue("--palette-right")).toBe(`${document.documentElement.clientWidth - 693}px`);
    // The stylesheet keeps it at 560 at least: max(field width, 560px).
    expect(dlg.style.getPropertyValue("--palette-field-w")).toBe("293px");
    // No header: no Close button; the field is the panel's first row, and it has focus.
    expect(within(dlg).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    expect(within(dlg).getByRole("combobox", { name: "Search" })).toHaveFocus();
    expect(within(within(dlg).getByRole("search", { name: "Search" })).getByText("Esc")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Search" })).not.toBeInTheDocument());
    expect(field).toHaveFocus();
  });
});
