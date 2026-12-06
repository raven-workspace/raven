import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { setImported } from "../engines/library/store";
import type { CardMeta } from "../engines/library/types";
import type { LibraryCommand } from "../engines/library/types";
import { browseList } from "../features/arsenal/browseList";
import { useArsenalStore } from "../features/arsenal/useArsenalStore";
import { useLastEngagementStore } from "../features/arsenal/useFillScope";
import { api } from "../lib/api";
import { makeQueryClient } from "../lib/queryClient";
import type { Engagement } from "../types/engagement";
import type { Host } from "../types/host";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const E1: Engagement = {
  id: "e1", name: "Lab A", kind: "lab", client: null, subLabel: null, scopeCidrs: ["10.10.10.0/24"],
  domain: null, startsAt: null, endsAt: null, timeboxStart: null, timeboxMinutes: null, status: "active",
  createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const H1: Host = {
  id: "h1", engagementId: "e1", name: "dc01", ip: "10.10.10.5", os: "windows", boardColumn: "information-gathering", boardManual: false,
  dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: "none", createdAt: 1, updatedAt: 1,
};
const cmd = (id: string, over: Partial<LibraryCommand>): LibraryCommand => ({
  id, title: id, tool: "zz", template: "zz", os: "any", runFrom: "attacker", goals: [], source: "raven", ...over,
});
const KERB_CARD: CardMeta = { id: "kerb-card", title: "Aardvark roasting", stage: "initial-foothold", category: "Active-Directory", os: "windows", file: "02-Cards/AD/Aardvark.md" };
const KERBRUTE_RAVEN = cmd("kerbrute-userenum", { title: "Aakerbrute user enum", tool: "aakerbrute", template: "kerbrute userenum {TARGET_IP}", category: "Active-Directory", why: "Find valid users." });
const NXC_RAVEN = cmd("nxc-smb", { title: "NXC SMB sweep", tool: "aanxc", template: "nxc smb {TARGET_IP}", category: "Active-Directory" });
const FM_CMD_IN_CARD = cmd("kerb-fm", { title: "GetUserSPNs", tool: "impacket", template: "GetUserSPNs {TARGET_IP}", source: "field-manual", cardId: "kerb-card" });
const SOCKS = cmd("socks-chisel", { title: "Zzchisel socks proxy", tool: "zzchisel", template: "chisel client {LHOST}", category: "Pivoting", why: "Reach the inner net." });
const CARD_B: CardMeta = { id: "web-card", title: "Zz Web card", stage: "initial-foothold", category: "Web", os: "any", file: "02-Cards/Web/Zz.md" };

describe("browseList", () => {
  it("cards first, then card-less commands under tool headings", () => {
    const NXC_2 = cmd("nxc-2", { title: "Second nxc", tool: "aanxc", category: "Active-Directory" });
    const KERB_2 = cmd("kerbrute-2", { title: "Kerbrute password spray", tool: "aakerbrute", category: "Active-Directory" });
    const s = browseList("Active-Directory", [KERBRUTE_RAVEN, KERB_2, NXC_RAVEN, NXC_2, FM_CMD_IN_CARD], [KERB_CARD], []);
    expect(s[0]).toEqual({ heading: null, rows: [expect.objectContaining({ type: "card", id: KERB_CARD.id })] });
    expect(s.slice(1).map((x) => x.heading)).toEqual(["aakerbrute", "aanxc"]);
    expect(s.flatMap((x) => x.rows).some((r) => r.id === FM_CMD_IN_CARD.id)).toBe(false);
  });

  it("puts a category's generators with its cards and skips other categories", () => {
    const s = browseList("Shells-and-Transfers", [KERBRUTE_RAVEN], [KERB_CARD], [{ id: "transfer", title: "Transfer a file", category: "Shells-and-Transfers" }]);
    expect(s).toEqual([{ heading: null, rows: [expect.objectContaining({ type: "generator", id: "transfer" })] }]);
  });
});

const nav: { current: string } = { current: "/arsenal" };
function mount(pending?: (release: (e: Engagement) => void) => void) {
  if (pending) m.engagementGet.mockImplementation(() => new Promise<Engagement>((r) => pending(r)));
  else m.engagementGet.mockResolvedValue(E1);
  m.engagementsList.mockResolvedValue([E1]);
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[nav.current]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const tree = () => within(screen.getByRole("tree", { name: "Categories" }));
const category = (name: RegExp) => tree().getByRole("treeitem", { name });
/** The items listed under the open category. */
const leaves = () => tree().getAllByRole("treeitem").filter((el) => el.getAttribute("aria-level") === "2");

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  useLastEngagementStore.setState({ engagementId: null, hostId: null });
  useArsenalStore.setState({ open: false, cardId: null, blockId: null, solo: null, lastRead: null });
  setImported({ commands: [KERBRUTE_RAVEN, NXC_RAVEN, FM_CMD_IN_CARD, SOCKS], cards: [KERB_CARD, CARD_B] });
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.settingsGet.mockResolvedValue({
    autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "10.10.14.9", listenerPort: "4444", kaliUser: "kali",
    windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [],
  });
  m.engagementsProgress.mockResolvedValue({});
  m.hostsList.mockResolvedValue([H1]);
  m.servicesList.mockResolvedValue([]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.logList.mockResolvedValue([]);
  m.tunnelsList.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.credentialsList.mockResolvedValue([]);
  m.credAttemptsList.mockResolvedValue([]);
  nav.current = "/arsenal";
});
afterEach(() => setImported({ commands: [], cards: [] }));

describe("browseList tools", () => {
  it("single-command tools share one closing 'Other tools' heading with their tool tag", () => {
    const solo = cmd("solo-dig", { title: "DC SRV records", tool: "dig", category: "Active-Directory" });
    const s = browseList("Active-Directory", [KERBRUTE_RAVEN, solo, NXC_RAVEN, cmd("nxc-2", { title: "Second nxc", tool: "aanxc", category: "Active-Directory" })], [], []);
    expect(s.map((x) => x.heading)).toEqual(["aanxc", "Other tools"]);
    expect(s[1]!.rows.map((r) => r.id)).toEqual(["kerbrute-userenum", "solo-dig"]);
  });
});

describe("the library rail, card column and On this card (design §5.4)", () => {
  it("opens on the first category's first item, its category open, never 'Pick a card.'", async () => {
    mount();
    // Active-Directory is first by label; its first row is the first card (A..).
    expect(await screen.findByRole("heading", { name: "Aardvark roasting" })).toBeInTheDocument();
    expect(screen.queryByText("Pick a card.")).not.toBeInTheDocument();
    expect(await tree().findByRole("treeitem", { name: "Aardvark roasting" })).toHaveAttribute("aria-selected", "true");
    expect(category(/^Active Directory/)).toHaveAttribute("aria-expanded", "true");
    // The three panes and the hint line are gone.
    expect(screen.queryByRole("tablist", { name: "Categories" })).toBeNull();
    expect(screen.queryByRole("listbox", { name: "Arsenal results" })).toBeNull();
    expect(screen.queryByRole("contentinfo")).toBeNull();
  });

  it("hovering another row changes neither the selection nor the card", async () => {
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    const first = tree().getByRole("treeitem", { name: "Aardvark roasting" });
    const other = tree().getByRole("treeitem", { name: /^Aakerbrute user enum/ });
    fireEvent.mouseMove(other);
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(other).toHaveAttribute("aria-selected", "false");
    expect(screen.queryByRole("heading", { name: "Aakerbrute user enum" })).not.toBeInTheDocument();
  });

  it("opens where you stopped", async () => {
    useArsenalStore.setState({ lastRead: { kind: "command", id: "socks-chisel" } });
    mount();
    expect(await screen.findByRole("heading", { name: "Zzchisel socks proxy" })).toBeInTheDocument();
    expect(screen.getByText("Reach the inner net.")).toBeInTheDocument();
    expect(category(/^Pivoting/)).toHaveAttribute("aria-expanded", "true");
  });

  it("opens at the card and command the opener named", async () => {
    useArsenalStore.setState({ cardId: "kerb-card", blockId: "kerb-fm" });
    mount();
    expect(await screen.findByRole("heading", { name: "Aardvark roasting" })).toBeInTheDocument();
    expect(document.activeElement?.id).toBe("block-kerb-fm");
    // Read once: the next opening starts at the top of the card.
    expect(useArsenalStore.getState().blockId).toBeNull();
  });

  it("Esc out of a search on a card's command opens its card at that command, and reopens there", async () => {
    const WEB_FM = cmd("web-fm", { title: "Zzferox dirs", tool: "zzferox", template: "feroxbuster -u {URL}", source: "field-manual", cardId: "web-card" });
    setImported({ commands: [KERBRUTE_RAVEN, NXC_RAVEN, FM_CMD_IN_CARD, SOCKS, WEB_FM], cards: [KERB_CARD, CARD_B] });
    const user = userEvent.setup();
    const { unmount } = mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    await user.type(screen.getByRole("textbox", { name: "Search the Arsenal" }), "zzferox");
    await user.click(await screen.findByRole("option", { name: /Zzferox dirs/ }));
    await user.keyboard("{Escape}");
    // Not the first item of the first category: the command's own card, at the command, its category open.
    expect(await screen.findByRole("heading", { name: "Zz Web card" })).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement?.id).toBe("block-web-fm"));
    expect(category(/^Web/)).toHaveAttribute("aria-expanded", "true");
    unmount();
    mount();
    expect(await screen.findByRole("heading", { name: "Zz Web card" })).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement?.id).toBe("block-web-fm"));
  });

  it("counts each category's items, has no Stage filter, and keeps one category open", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    expect(screen.queryByRole("region", { name: "Stage" })).toBeNull();
    // Cards plus card-less commands (plus generators) in the category: the items listed under it.
    expect(category(/^Active Directory/)).toHaveTextContent(String(leaves().length));
    await user.click(category(/^Pivoting/));
    expect(category(/^Pivoting/)).toHaveAttribute("aria-expanded", "true");
    expect(category(/^Active Directory/)).toHaveAttribute("aria-expanded", "false");
    expect(leaves().map((el) => el.getAttribute("title"))).toContain("Zzchisel socks proxy");
    expect(leaves().map((el) => el.getAttribute("title"))).not.toContain("Aardvark roasting");
    // The card on screen stays until another item is picked.
    expect(screen.getByRole("heading", { name: "Aardvark roasting" })).toBeInTheDocument();
  });

  it("until the engagement kind is known, lists no command that needs a verdict", async () => {
    const BANNED = cmd("zz-banned", { title: "Aabanned sweep", tool: "aabanned", template: "sqlmap -u {URL}", category: "Active-Directory", exam: "banned" });
    setImported({ commands: [KERBRUTE_RAVEN, NXC_RAVEN, FM_CMD_IN_CARD, SOCKS, BANNED], cards: [KERB_CARD, CARD_B] });
    let release!: (e: Engagement) => void;
    useLastEngagementStore.setState({ engagementId: "e1", hostId: "h1" });
    mount((r) => (release = r));
    await screen.findByRole("button", { name: /^Fill for host/ });
    expect(await tree().findByRole("treeitem", { name: /^Aakerbrute user enum/ })).toBeInTheDocument();
    expect(tree().queryByRole("treeitem", { name: /^Aabanned sweep/ })).not.toBeInTheDocument();
    // An exam sim keeps it hidden; a lab would have shown it.
    await act(async () => release({ ...E1, kind: "exam-sim" }));
    expect(await screen.findByRole("heading", { name: "Aardvark roasting" })).toBeInTheDocument();
    expect(tree().queryByRole("treeitem", { name: /^Aabanned sweep/ })).not.toBeInTheDocument();
  });

  it("lists card-less commands under 'Other tools' with their tool, and a command reads in the card column", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    expect(tree().getByText("Other tools")).toBeInTheDocument();
    const row = tree().getByRole("treeitem", { name: /^Aakerbrute user enum/ });
    expect(row).toHaveTextContent("aakerbrute");
    await user.click(row);
    expect(await screen.findByRole("heading", { name: "Aakerbrute user enum" })).toBeInTheDocument();
    expect(screen.getByText("Find valid users.")).toBeInTheDocument();
    expect(await screen.findByText((_, el) => el?.tagName === "PRE" && el.textContent === "kerbrute userenum {TARGET_IP}")).toBeInTheDocument();
  });

  it("a search turns the tree into the hit list grouped by category", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    await user.type(screen.getByRole("textbox", { name: "Search the Arsenal" }), "zzchisel");
    const list = within(screen.getByRole("listbox", { name: "Arsenal results" }));
    expect(await list.findByRole("option", { name: /Zzchisel socks proxy/ })).toBeInTheDocument();
    expect(list.queryByRole("option", { name: /Aakerbrute/ })).toBeNull();
    expect(list.getByRole("group", { name: "Pivoting" })).toBeInTheDocument();
    expect(screen.queryByRole("tree", { name: "Categories" })).toBeNull();
  });

  it("searching 'lateral movement' shows Pivoting items", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    await user.type(screen.getByRole("textbox", { name: "Search the Arsenal" }), "lateral movement");
    expect(await screen.findByRole("option", { name: /Zzchisel socks proxy/ })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Pivoting" })).toBeInTheDocument();
  });

  it("/ focuses the search with no engagement", async () => {
    m.engagementsList.mockResolvedValue([]);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={["/arsenal"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("No active engagement");
    await user.keyboard("/");
    expect(screen.getByRole("textbox", { name: "Search the Arsenal" })).toHaveFocus();
  });

  it("browsing a command leaves the drawer's open card alone", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    act(() => useArsenalStore.setState({ cardId: "web-card" }));
    await user.click(tree().getByRole("treeitem", { name: /^Aakerbrute user enum/ }));
    expect(await screen.findByRole("heading", { name: "Aakerbrute user enum" })).toBeInTheDocument();
    expect(useArsenalStore.getState().cardId).toBe("web-card");
  });

  it("Esc clears the search before it leaves, and the tree opens on what was picked", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    const box = screen.getByRole("textbox", { name: "Search the Arsenal" });
    await user.type(box, "zzchisel");
    await screen.findByRole("heading", { name: "Zzchisel socks proxy" });
    await user.keyboard("{Escape}");
    expect(box).toHaveValue("");
    expect(category(/^Pivoting/)).toHaveAttribute("aria-expanded", "true");
  });

  it("/ and A focus the search", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    await user.keyboard("/");
    expect(screen.getByRole("textbox", { name: "Search the Arsenal" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await user.click(document.body);
    await user.keyboard("a");
    expect(screen.getByRole("textbox", { name: "Search the Arsenal" })).toHaveFocus();
    expect(useArsenalStore.getState().open).toBe(false);
  });

  it("tree keys: ↑↓ move and show, → reads or opens, ← backs out to the category and closes it", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    await user.click(screen.getByRole("textbox", { name: "Search the Arsenal" }));
    await user.keyboard("{ArrowDown}");
    expect(tree().getByRole("treeitem", { name: "Aardvark roasting" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    const second = leaves()[1]!;
    expect(second).toHaveFocus();
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("heading", { name: second.getAttribute("title")! })).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("region", { name: "Reading" }).contains(document.activeElement)).toBe(true);
    await user.keyboard("{ArrowLeft}");
    expect(second).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(category(/^Active Directory/)).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(category(/^Active Directory/)).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{ArrowDown}");
    expect(category(/^Client Side Attacks/)).toHaveFocus();
    await user.keyboard("{Home}");
    expect(category(/^Active Directory/)).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(category(/^Active Directory/)).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{ArrowRight}");
    expect(leaves()[0]).toHaveFocus();
    expect(await screen.findByRole("heading", { name: "Aardvark roasting" })).toBeInTheDocument();
  });

  it("in a search, ↓ from the field walks the hits and ↑ from the first goes back", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    const box = screen.getByRole("textbox", { name: "Search the Arsenal" });
    await user.type(box, "zz");
    await user.keyboard("{ArrowDown}");
    const list = screen.getByRole("listbox", { name: "Arsenal results" });
    expect(list).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(within(list).getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(box).toHaveFocus();
  });

  it("On this card lists the card's commands, numbered, and Also in Raven last; a click goes to the command", async () => {
    const ALSO = cmd("kerb-also", { title: "Zz also roast", tool: "zz", template: "zz", goals: ["g-kerb"] });
    setImported({ commands: [KERBRUTE_RAVEN, NXC_RAVEN, { ...FM_CMD_IN_CARD, goals: ["g-kerb"] }, SOCKS, ALSO], cards: [KERB_CARD, CARD_B] });
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Aardvark roasting" });
    const aside = within(screen.getByRole("complementary", { name: "Outline" }));
    const outline = within(aside.getByRole("navigation", { name: "On this card" }));
    expect(outline.getAllByRole("button").map((b) => b.textContent)).toEqual(["1GetUserSPNs", "Also in Raven"]);
    expect(screen.getByText("1 command")).toBeInTheDocument();
    // The drawer's strip of block names is gone from the card.
    expect(screen.getAllByRole("navigation", { name: "On this card" }).every((n) => n.closest("[data-arsenal-browse]") !== null && !n.closest("article"))).toBe(true);
    await user.click(outline.getByRole("button", { name: /GetUserSPNs/ }));
    expect(document.activeElement?.id).toBe("block-kerb-fm");
  });

  it("the transfer generator is a link to Payloads", async () => {
    const user = userEvent.setup();
    mount();
    await user.type(await screen.findByRole("textbox", { name: "Search the Arsenal" }), "transfer a file");
    await user.keyboard("{ArrowDown}");
    // Selected, the card column points to Payloads; the generator itself is not rendered here.
    const link = await screen.findByRole("link", { name: /Open in Payloads/ });
    expect(link).toHaveAttribute("href", "/payloads?generator=transfer");
    expect(screen.queryByRole("region", { name: "Transfer a file" })).not.toBeInTheDocument();
  });
});
