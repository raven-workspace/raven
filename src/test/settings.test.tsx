import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../features/settings/SettingsPage/SettingsPage";
import { api } from "../lib/api";
import { RavenError } from "../types/errors";

vi.mock("../lib/api");
const m = vi.mocked(api, true);
const onLocked = vi.fn();

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SettingsPage onRestored={onLocked} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)", "Docker build", "Mac"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
  m.diskEncryption.mockResolvedValue("on");
  m.backupsList.mockResolvedValue([
    { file: "a.bak", reason: "daily", createdAt: 1_700_000_000_000, sizeBytes: 1_258_291 },
  ]);
});

describe("settings", () => {
  it("About opens the open source licences from the app bundle, loading them only when asked (RAV-73)", async () => {
    const user = userEvent.setup();
    m.thirdPartyNotices.mockResolvedValue("Third-party notices for Raven Workspace Community Edition\n\nportable-pty 0.9.0");
    mount();
    const about = (await screen.findByRole("heading", { name: "About" })).closest("section")!;
    expect(within(about).getByText(/source-available under PolyForm Shield 1\.0\.0/)).toBeInTheDocument();
    expect(m.thirdPartyNotices).not.toHaveBeenCalled();
    await user.click(within(about).getByRole("button", { name: "Open source licences" }));
    const dialog = await screen.findByRole("dialog", { name: "Open source licences" });
    expect(await within(dialog).findByText(/portable-pty 0\.9\.0/)).toHaveClass("about-section__notices");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("About says when the licences can't be read", async () => {
    const user = userEvent.setup();
    m.thirdPartyNotices.mockRejectedValue(new RavenError("io", "io error: No such file or directory"));
    mount();
    await user.click(await screen.findByRole("button", { name: "Open source licences" }));
    expect(await screen.findByText("Couldn't load the licences")).toBeInTheDocument();
  });

  it("the report text note says new reports copy it and started ones keep theirs, first in the panel (RAV-32, §6.2)", async () => {
    mount();
    const note = await screen.findByText("Raven copies these into each new report. Changing them here doesn't change reports you've already started.");
    expect(note).toHaveClass("settings-page__note");
    expect(note.parentElement!.firstElementChild).toBe(note);
    expect(note.closest("section")).toHaveAttribute("id", "settings-report");
  });

  it("panels run Attacker, Security, Backups, CVE lookup, Report details, Field Manual, About (§6.2)", async () => {
    mount();
    await screen.findByRole("heading", { name: "CVE lookup" });
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual(["Attacker", "Security", "Backups", "CVE lookup", "Report details", "Field Manual", "About"]);
  });

  describe("disk encryption (RAV-118)", () => {
    const row = async () => {
      const security = (await screen.findByRole("heading", { name: "Security" })).closest("section")!;
      return within(security).getByRole("group", { name: "Disk encryption" });
    };
    const OFF = "Full-disk encryption is off. Files your tools write to engagement folders aren't protected if this disk is lost or copied.";
    const UNKNOWN = "Raven couldn't check whether this disk is encrypted.";

    const NOTE = "Engagement folders sit outside the vault, unencrypted. Only full-disk encryption protects the files your tools write there.";

    it("says Checking… while the check runs, and the note is there from the start", async () => {
      m.diskEncryption.mockReturnValue(new Promise(() => {}));
      mount();
      const group = await row();
      expect(within(group).getByText("Checking…")).toHaveAttribute("data-variant", "default");
      expect(within(group).getByText((_, el) => el?.tagName === "P" && el.textContent === NOTE)).toHaveClass("settings-page__note");
    });

    it("on shows the state, the note and no warning", async () => {
      mount();
      const group = await row();
      expect(await within(group).findByText("On")).toHaveAttribute("data-variant", "accent");
      expect(within(group).getByText((_, el) => el?.tagName === "P" && el.textContent === NOTE)).toBeInTheDocument();
      expect(within(group).getByText("full-disk")).toHaveClass("settings-page__nowrap");
      expect(within(group).queryByText(OFF)).not.toBeInTheDocument();
      expect(within(group).queryByText(UNKNOWN)).not.toBeInTheDocument();
    });

    it("off shows the warning in the warning colour", async () => {
      m.diskEncryption.mockResolvedValue("off");
      mount();
      const group = await row();
      expect(await within(group).findByText("Off")).toHaveAttribute("data-variant", "warn");
      expect(within(group).getByText(OFF)).toHaveClass("settings-page__warning");
      // The warning follows the note.
      const ps = within(group).getAllByText((_, el) => el?.tagName === "P");
      expect(ps.map((p) => p.textContent)).toEqual([NOTE, OFF]);
    });

    it("unknown has its own wording", async () => {
      m.diskEncryption.mockResolvedValue("unknown");
      mount();
      const group = await row();
      expect(await within(group).findByText("Unknown")).toHaveAttribute("data-variant", "warn");
      expect(within(group).getByText(UNKNOWN)).toHaveClass("settings-page__warning");
      expect(within(group).queryByText(OFF)).not.toBeInTheDocument();
    });

    it("a check that fails outright reads as unknown, never on", async () => {
      m.diskEncryption.mockRejectedValue(new RavenError("io", "io error: background task failed"));
      mount();
      const group = await row();
      expect(await within(group).findByText(UNKNOWN)).toBeInTheDocument();
      expect(within(group).getByText("Unknown")).toBeInTheDocument();
    });
  });

  it("lists backups with human-readable size and reason chip", async () => {
    mount();
    expect(await screen.findByText("1.2 MB")).toBeInTheDocument();
    expect(screen.getByText("daily")).toBeInTheDocument();
  });

  it("Security holds Auto-lock after with its unit and hint; Backups to keep is in Backups (design §6.2)", async () => {
    mount();
    const security = (await screen.findByRole("heading", { name: "Security" })).closest("section")!;
    const input = await within(security).findByLabelText("Auto-lock after");
    expect(input).toHaveAccessibleDescription("Raven locks when you have been away this long. 1 to 240.");
    expect(input.nextElementSibling).toHaveTextContent("minutes");
    expect(within(security).queryByLabelText("Backups to keep")).toBeNull();
    // Outside an engagement, there's no engagement's setting to show.
    expect(within(security).queryByRole("switch")).toBeNull();
    const backups = screen.getByRole("heading", { name: "Backups" }).closest("section")!;
    expect(within(backups).getByLabelText("Backups to keep")).toHaveValue(14);
    expect(
      within(backups).getByText("Raven backs up daily when you unlock, and before a migration or a restore. Past this many, the oldest go."),
    ).toHaveClass("settings-page__note");
  });

  it("saves Backups to keep from the Backups panel", async () => {
    const user = userEvent.setup();
    m.settingsUpdate.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 20, machines: [], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
    mount();
    const input = await screen.findByLabelText("Backups to keep");
    await user.clear(input);
    await user.type(input, "20");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledWith({ backupRetention: 20 });
  });

  it("says No backups yet when there are none, with no empty list", async () => {
    m.backupsList.mockResolvedValue([]);
    mount();
    expect(await screen.findByText("No backups yet")).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("saves auto-lock minutes on blur", async () => {
    const user = userEvent.setup();
    m.settingsUpdate.mockResolvedValue({ autoLockMinutes: 10, backupRetention: 14, machines: ["Kali (VM)", "Docker build", "Mac"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
    mount();
    const input = await screen.findByLabelText("Auto-lock after");
    await user.clear(input);
    await user.type(input, "10");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledWith({ autoLockMinutes: 10 });
  });

  it("shows the backend field error and rejects out-of-range input", async () => {
    const user = userEvent.setup();
    m.settingsUpdate.mockRejectedValue(new RavenError("validation", "Must be 1 to 240", "autoLockMinutes"));
    mount();
    const input = await screen.findByLabelText("Auto-lock after");
    expect(input).toHaveAttribute("max", "240");
    await user.clear(input);
    await user.type(input, "5");
    await user.tab();
    expect(await screen.findByText("Must be 1 to 240")).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "999");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledTimes(1);
  });

  it("NVD API key: the head chip says whether one is stored, saves from the password field and never displays the key", async () => {
    const user = userEvent.setup();
    m.settingsUpdate.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)", "Docker build", "Mac"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: true, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
    mount();
    const input = await screen.findByLabelText("NVD API key");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("placeholder", "Paste your key");
    const head = screen.getByRole("heading", { name: "CVE lookup" }).closest("header")!;
    expect(within(head).getByText("No key")).toHaveAttribute("data-variant", "default");
    expect(screen.getByRole("button", { name: "Save key" })).toBeDisabled();
    await user.type(input, "0f1e2d3c-key{Enter}");
    expect(m.settingsUpdate).toHaveBeenCalledWith({ nvdApiKey: "0f1e2d3c-key" });
    expect(await within(head).findByText("Key set")).toHaveAttribute("data-variant", "accent");
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("placeholder", "Paste a new key to replace it");
    expect(screen.queryByDisplayValue("0f1e2d3c-key")).toBeNull();
    // Clearing sends an empty string.
    await user.click(screen.getByRole("button", { name: "Clear key" }));
    expect(m.settingsUpdate).toHaveBeenLastCalledWith({ nvdApiKey: "" });
  });

  it("Back up now creates a backup", async () => {
    const user = userEvent.setup();
    m.backupNow.mockResolvedValue({ file: "b.bak", reason: "manual", createdAt: 1, sizeBytes: 10 });
    mount();
    await user.click(await screen.findByRole("button", { name: "Back up now" }));
    expect(m.backupNow).toHaveBeenCalled();
  });

  it("Back up now shows Backing up… while pending", async () => {
    const user = userEvent.setup();
    let finish: (b: { file: string; reason: string; createdAt: number; sizeBytes: number }) => void = () => {};
    m.backupNow.mockReturnValue(new Promise((r) => (finish = r)));
    mount();
    await user.click(await screen.findByRole("button", { name: "Back up now" }));
    const btn = await screen.findByRole("button", { name: "Backing up…" });
    expect(btn).toBeDisabled();
    finish({ file: "b.bak", reason: "manual", createdAt: 1, sizeBytes: 10 });
    expect(await screen.findByRole("button", { name: "Back up now" })).toBeEnabled();
  });

  it("restore asks for confirmation then locks", async () => {
    const user = userEvent.setup();
    m.backupRestore.mockResolvedValue(null);
    mount();
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "Restore this backup? Raven will save a backup of the current data first, then lock. Unlock with your password to continue.",
      ),
    ).toBeInTheDocument();
    expect(m.backupRestore).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    expect(m.backupRestore).toHaveBeenCalledWith("a.bak");
    await vi.waitFor(() => expect(onLocked).toHaveBeenCalled());
  });

  it("restore dialog names the backup by date and reason", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(new Date(1_700_000_000_000).toLocaleString())).toBeInTheDocument();
    expect(within(dialog).getByText("daily")).toBeInTheDocument();
  });

  it("a failed restore that left the backend locked moves the UI to locked", async () => {
    const user = userEvent.setup();
    m.backupRestore.mockRejectedValue(new RavenError("io", "rename failed"));
    m.vaultStatus.mockResolvedValue({ exists: true, unlocked: false });
    mount();
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Restore" }));
    await vi.waitFor(() => expect(onLocked).toHaveBeenCalled());
    expect(m.vaultStatus).toHaveBeenCalled();
  });

  it("a failed restore with the backend still unlocked shows the error", async () => {
    const user = userEvent.setup();
    m.backupRestore.mockRejectedValue(new RavenError("validation", "This backup was made with a different password", "file"));
    m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
    mount();
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Restore" }));
    expect(await screen.findByText("This backup was made with a different password")).toBeInTheDocument();
    expect(onLocked).not.toHaveBeenCalled();
  });

  it("attacker IP setting rejects a non-IP", async () => {
    const user = userEvent.setup();
    m.settingsUpdate.mockRejectedValue(new RavenError("validation", "Must be an IPv4 address", "attackerIp"));
    mount();
    const note = await screen.findByText("Filled into checklist commands as LHOST and LPORT");
    const input = await screen.findByLabelText("Your IP (tun0)");
    // On the IP and port's row, to the port's right.
    expect(note.parentElement).toContainElement(input);
    await user.type(input, "not-an-ip");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledWith({ attackerIp: "not-an-ip" });
    expect(await screen.findByText("Must be an IPv4 address")).toBeInTheDocument();
  });

  it("saves the listener port on blur", async () => {
    const user = userEvent.setup();
    m.settingsUpdate.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: [], attackerIp: "", listenerPort: "4444", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
    mount();
    await user.type(await screen.findByLabelText("Listener port"), "4444");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledWith({ listenerPort: "4444" });
  });

  it("Kali user and tools folders save", async () => {
    const user = userEvent.setup();
    m.settingsUpdate.mockResolvedValue({
      autoLockMinutes: 30, backupRetention: 14, machines: [], attackerIp: "", listenerPort: "",
      kaliUser: "op", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [],
    });
    mount();
    const ku = await screen.findByLabelText("Kali user");
    await user.clear(ku);
    await user.type(ku, "op");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledWith({ kaliUser: "op" });
    const wt = await screen.findByLabelText("Windows tools folder (on Kali)");
    await user.clear(wt);
    await user.type(wt, "/opt/win");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledWith({ windowsToolsDir: "/opt/win" });
    const lt = await screen.findByLabelText("Linux tools folder (on Kali)");
    await user.clear(lt);
    await user.type(lt, "/opt/lin");
    await user.tab();
    expect(m.settingsUpdate).toHaveBeenCalledWith({ linuxToolsDir: "/opt/lin" });
  });
});
