import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngagementFolderRow, MISSING_NOTE, PLANNED_NOTE, UNENCRYPTED_NOTE } from "../features/engagements/EngagementFolderRow/EngagementFolderRow";
import { DISK_ENCRYPTION } from "../features/settings/queries";
import { api } from "../lib/api";
import { setOs } from "../lib/shortcuts";
import { RavenError } from "../types/errors";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const STORED = { path: "/Users/op/Raven.noindex/forge", display: "~/Raven.noindex/forge", planned: false, missing: false };
const PLANNED = { path: "/Users/op/Raven.noindex/forge", display: "~/Raven.noindex/forge", planned: true, missing: false };

async function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EngagementFolderRow engagementId="e1" />
    </QueryClientProvider>,
  );
  const row = await screen.findByRole("group", { name: "Engagement folder" });
  await within(row).findByText(/~\/Raven/);
  return row;
}

beforeEach(() => {
  vi.resetAllMocks();
  setOs("mac");
  m.diskEncryption.mockResolvedValue("on");
  m.revealInFinder.mockResolvedValue();
});
afterEach(() => setOs("mac"));

describe("engagement folder row (RAV-108)", () => {
  it("shows the stored folder, says it's unencrypted, and reveals it in Finder", async () => {
    const user = userEvent.setup();
    m.engagementFolder.mockResolvedValue(STORED);
    const row = await mount();
    expect(m.engagementFolder).toHaveBeenCalledWith("e1");
    expect(within(row).getByText("~/Raven.noindex/forge")).toBeInTheDocument();
    expect(within(row).getByText(UNENCRYPTED_NOTE)).toBeInTheDocument();
    expect(within(row).queryByText(PLANNED_NOTE)).not.toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Reveal in Finder" }));
    expect(m.revealInFinder).toHaveBeenCalledWith("/Users/op/Raven.noindex/forge");
  });

  it("before the first session, shows where the folder will be and offers no Reveal", async () => {
    m.engagementFolder.mockResolvedValue(PLANNED);
    const row = await mount();
    expect(within(row).getByText("~/Raven.noindex/forge")).toBeInTheDocument();
    expect(within(row).getByText(PLANNED_NOTE)).toBeInTheDocument();
    expect(within(row).getByText(UNENCRYPTED_NOTE)).toBeInTheDocument();
    expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  });

  it("once a close-out has deleted the folder, says it isn't on disk and offers no Reveal (RAV-119)", async () => {
    m.engagementFolder.mockResolvedValue({ ...STORED, missing: true });
    const row = await mount();
    expect(within(row).getByText(MISSING_NOTE)).toBeInTheDocument();
    expect(within(row).queryByText(PLANNED_NOTE)).not.toBeInTheDocument();
    expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  });

  it("names the file manager on Linux", async () => {
    setOs("linux");
    m.engagementFolder.mockResolvedValue({ ...STORED, path: "/home/kali/Raven/forge", display: "~/Raven/forge" });
    const row = await mount();
    expect(within(row).getByRole("button", { name: "Reveal in file manager" })).toBeInTheDocument();
  });

  it("carries RAV-118's warning when full-disk encryption is off or unknown, and none when on", async () => {
    m.engagementFolder.mockResolvedValue(STORED);
    let row = await mount();
    expect(within(row).queryByText(DISK_ENCRYPTION.off.warning!)).not.toBeInTheDocument();

    for (const state of ["off", "unknown"] as const) {
      document.body.innerHTML = "";
      m.diskEncryption.mockResolvedValue(state);
      row = await mount();
      expect(await within(row).findByText(DISK_ENCRYPTION[state].warning!)).toBeInTheDocument();
    }
  });

  it("says so when Reveal fails (the folder was deleted since)", async () => {
    const user = userEvent.setup();
    m.engagementFolder.mockResolvedValue(STORED);
    m.revealInFinder.mockRejectedValue(new RavenError("io", "No such file or directory"));
    const row = await mount();
    await user.click(within(row).getByRole("button", { name: "Reveal in Finder" }));
    expect(await within(row).findByRole("alert")).toHaveTextContent("No such file or directory");
  });
});
