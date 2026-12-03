import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsOverlay } from "../features/settings/SettingsOverlay/SettingsOverlay";
import { sectionOfHash, useOpenSettings, useSettingsLink, useSettingsOverlay } from "../features/settings/settingsOverlay";
import { api } from "../lib/api";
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

function mount({ overlay = true } = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/e/e1"]}>
        <Routes>
          <Route path="*" element={<><Where /><Openers />{overlay && <SettingsOverlay />}</>} />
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

  it("a /settings hash names its section", () => {
    expect(sectionOfHash("#field-manual")).toBe("field-manual");
    expect(sectionOfHash("#settings-cve")).toBe("cve");
    expect(sectionOfHash("")).toBeNull();
  });
});
