import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsOverlay } from "../features/settings/SettingsOverlay/SettingsOverlay";
import { sectionOfHash, useOpenSettings, useSettingsLink, useSettingsOverlay } from "../features/settings/settingsOverlay";
import { api } from "../lib/api";
import type { Engagement } from "../types/engagement";
import type { Settings } from "../types/settings";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const settings: Settings = {
  autoLockMinutes: 30, backupRetention: 14, machines: [], attackerIp: "", listenerPort: "", kaliUser: "kali",
  windowsToolsDir: "", linuxToolsDir: "", fieldManualPath: "", nvdKeySet: false, reportName: "", reportEmail: "",
  reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [],
};

const NAV = ["Attacker", "Security", "Backups", "CVE lookup", "Report details", "Field Manual", "About"];

function Where() {
  const { pathname, hash } = useLocation();
  return <p data-testid="where">{pathname + hash}</p>;
}

/** What opens Settings: a button (the rail's Gear, the Manual's empty state) and a link (LHOST). */
function Openers() {
  const open = useOpenSettings();
  const link = useSettingsLink("attacker");
  return (
    <>
      <button type="button" onClick={(e) => open(undefined, e.currentTarget)}>
        Gear
      </button>
      <button type="button" onClick={(e) => open("field-manual", e.currentTarget)}>
        Open Field Manual settings
      </button>
      <Link {...link}>LHOST</Link>
    </>
  );
}

function mount({ overlay = true, engagementId }: { overlay?: boolean; engagementId?: string } = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/e/e1"]}>
        <Routes>
          <Route path="*" element={<><Where /><Openers />{overlay && <SettingsOverlay engagementId={engagementId} />}</>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const dialog = () => screen.getByRole("dialog", { name: "Settings" });
const nav = () => within(dialog()).getByRole("navigation", { name: "Settings sections" });
const current = () => within(nav()).getAllByRole("button").find((b) => b.getAttribute("aria-current") === "location")?.textContent;

beforeEach(() => {
  m.settingsGet.mockResolvedValue(settings);
  m.backupsList.mockResolvedValue([]);
  m.fieldManualLoad.mockResolvedValue(null);
  m.diskEncryption.mockResolvedValue("on");
  m.thirdPartyNotices.mockResolvedValue("Some licence text");
});

afterEach(() => {
  useSettingsOverlay.getState().close();
});

describe("Settings over the window (design §6.1)", () => {
  it("opens over the window on Attacker, with the section nav, and the route stays where it was", async () => {
    mount();
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toHaveAttribute("aria-modal", "true");
    expect(within(nav()).getAllByRole("button").map((b) => b.textContent)).toEqual(NAV);
    expect(current()).toBe("Attacker");
    expect(within(dialog()).getByRole("button", { name: "Close settings" })).toBeVisible();
    expect(await within(dialog()).findByRole("heading", { name: "Attacker" })).toBeVisible();
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1");
  });

  it("⌘, again closes it and focus goes back to what opened it", async () => {
    mount();
    const gear = screen.getByRole("button", { name: "Gear" });
    await userEvent.click(gear);
    await screen.findByRole("dialog", { name: "Settings" });
    await userEvent.keyboard("{Meta>},{/Meta}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(gear).toHaveFocus();
  });

  it("Esc closes it and focus goes back to what opened it", async () => {
    mount();
    const gear = screen.getByRole("button", { name: "Gear" });
    await userEvent.click(gear);
    await screen.findByRole("dialog", { name: "Settings" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(gear).toHaveFocus();
  });

  it("the X closes it", async () => {
    mount();
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Settings" })).getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
  });

  it("opening at Field Manual starts on Field Manual", async () => {
    mount();
    await userEvent.click(screen.getByRole("button", { name: "Open Field Manual settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    expect(current()).toBe("Field Manual");
  });

  it("a click on a section makes it the section in view", async () => {
    mount();
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    await screen.findByRole("dialog", { name: "Settings" });
    await userEvent.click(within(nav()).getByRole("button", { name: "Report details" }));
    expect(current()).toBe("Report details");
  });

  it("a link into Settings opens the overlay where it is mounted, and the page where it isn't", async () => {
    const { unmount } = mount();
    await userEvent.click(screen.getByRole("link", { name: "LHOST" }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(screen.getByTestId("where")).toHaveTextContent("/e/e1");
    unmount();
    mount({ overlay: false });
    await userEvent.click(screen.getByRole("link", { name: "LHOST" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/settings#settings-attacker");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("About's Open source licences opens over it, and Esc closes only that", async () => {
    mount();
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    const settingsDialog = await screen.findByRole("dialog", { name: "Settings" });
    await userEvent.click(within(settingsDialog).getByRole("button", { name: "Open source licences" }));
    expect(await screen.findByRole("dialog", { name: "Open source licences" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Open source licences" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
  });

  it("a click holds its section until something else scrolls the panels (focus moving into a panel, too)", async () => {
    // jsdom has no layout: each panel is 400 tall, one under the next, in a scroll 800 tall.
    const order = ["settings-attacker", "settings-security", "settings-backups", "settings-cve", "settings-report", "field-manual", "settings-about"];
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const scroller = this.ownerDocument.querySelector<HTMLElement>(".settings-overlay__scroll");
      const i = order.indexOf(this.id);
      const top = i < 0 ? 0 : 24 + i * 400 - (scroller?.scrollTop ?? 0);
      return { top, bottom: top + 400, left: 0, right: 0, width: 0, height: 400, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(24 + 7 * 400);
    const client = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    try {
      mount();
      await userEvent.click(screen.getByRole("button", { name: "Gear" }));
      await screen.findByRole("dialog", { name: "Settings" });
      const scroller = document.querySelector<HTMLElement>(".settings-overlay__scroll")!;
      await userEvent.click(within(nav()).getByRole("button", { name: "About" }));
      expect(scroller.scrollTop).toBeGreaterThan(2000);
      // The scroll that brought About to the top keeps it current.
      fireEvent.scroll(scroller);
      expect(current()).toBe("About");
      // Tab into the Attacker panel: the browser scrolls it into view, and the nav follows.
      scroller.scrollTop = 0;
      fireEvent.scroll(scroller);
      expect(current()).toBe("Attacker");
    } finally {
      rect.mockRestore();
      height.mockRestore();
      client.mockRestore();
    }
  });

  it("a /settings hash names its section", () => {
    expect(sectionOfHash("#field-manual")).toBe("field-manual");
    expect(sectionOfHash("#settings-cve")).toBe("cve");
    expect(sectionOfHash("")).toBeNull();
  });
});

describe("Security: Clear terminal history on lock (design §6.2, RAV-260)", () => {
  const ENGAGEMENT = { id: "e1", name: "OSCP exam sim 2", clearTerminalOnLock: false } as Engagement;
  let stored: boolean;
  beforeEach(() => {
    stored = false;
    m.engagementGet.mockImplementation(async () => ({ ...ENGAGEMENT, clearTerminalOnLock: stored }));
    m.engagementSetClearTerminalOnLock.mockImplementation(async (_id, on) => {
      stored = on;
      return { ...ENGAGEMENT, clearTerminalOnLock: on };
    });
  });
  const security = async () => (await within(dialog()).findByRole("heading", { name: "Security" })).closest("section")!;

  it("a switch for the open engagement, named in its note; a click on the label turns it on and off", async () => {
    mount({ engagementId: "e1" });
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    const panel = await security();
    const sw = await within(panel).findByRole("switch", { name: "Clear terminal history on lock" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveAccessibleDescription(
      "For OSCP exam sim 2, the open engagement. Lock and clear (⌥⌘L) does it once, for every engagement.",
    );
    await userEvent.click(within(panel).getByText("Clear terminal history on lock"));
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
    expect(m.engagementSetClearTerminalOnLock).toHaveBeenLastCalledWith("e1", true);
    await userEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "false"));
    expect(m.engagementSetClearTerminalOnLock).toHaveBeenLastCalledWith("e1", false);
    expect(stored).toBe(false);
  });

  it("reads and writes the open engagement's own setting, never another's", async () => {
    const byId: Record<string, boolean> = { e1: false, e2: true };
    m.engagementGet.mockImplementation(async (id) => ({ ...ENGAGEMENT, id, name: id === "e2" ? "HTB Forge" : ENGAGEMENT.name, clearTerminalOnLock: byId[id]! }));
    m.engagementSetClearTerminalOnLock.mockImplementation(async (id, on) => {
      byId[id] = on;
      return { ...ENGAGEMENT, id, clearTerminalOnLock: on };
    });
    mount({ engagementId: "e2" });
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    const panel = await security();
    const sw = await within(panel).findByRole("switch", { name: "Clear terminal history on lock" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    expect(sw).toHaveAccessibleDescription(expect.stringMatching(/^For HTB Forge, the open engagement\./));
    await userEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "false"));
    expect(m.engagementSetClearTerminalOnLock.mock.calls).toEqual([["e2", false]]);
    expect(byId).toEqual({ e1: false, e2: false });
    expect(m.engagementGet).not.toHaveBeenCalledWith("e1");
  });

  it("shows the engagement's stored setting", async () => {
    stored = true;
    mount({ engagementId: "e1" });
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    const sw = await within(await security()).findByRole("switch", { name: "Clear terminal history on lock" });
    expect(sw).toHaveAttribute("aria-checked", "true");
  });

  it("outside an engagement the row is hidden", async () => {
    mount();
    await userEvent.click(screen.getByRole("button", { name: "Gear" }));
    const panel = await security();
    await within(panel).findByRole("group", { name: "Disk encryption" });
    expect(within(panel).queryByRole("switch")).toBeNull();
    expect(within(panel).queryByText("Clear terminal history on lock")).toBeNull();
    expect(m.engagementGet).not.toHaveBeenCalled();
  });
});
