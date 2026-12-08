import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { api } from "../lib/api";
import type { Engagement } from "../types/engagement";
import { RavenError } from "../types/errors";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const DAY = 86_400_000;

function eng(over: Partial<Engagement> & Pick<Engagement, "id" | "name">): Engagement {
  return {
    kind: "lab",
    client: null,
    subLabel: null,
    scopeCidrs: [],
    domain: null,
    startsAt: null,
    endsAt: null,
    timeboxStart: null,
    timeboxMinutes: null,
    status: "active",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    lastActivityAt: null,
    lastRanOn: null, msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
    ...over,
  };
}

let list: Engagement[];

function fixtures(): Engagement[] {
  const now = Date.now();
  return [
    eng({
      id: "e1",
      name: "Exam sim 2",
      kind: "exam-sim",
      subLabel: "AD + 3 standalone",
      scopeCidrs: ["10.10.61.0/24", "10.10.10.5"],
      domain: "mock.exam",
      startsAt: now - 2 * DAY,
      endsAt: now + 2 * DAY,
      timeboxStart: now - 3_600_000,
      timeboxMinutes: 1440,
      lastActivityAt: now - 60_000,
    }),
    eng({
      id: "e4",
      name: "Northwind external",
      kind: "client",
      client: "Northwind Traders",
      subLabel: "external only",
      scopeCidrs: ["203.0.113.0/24"],
      domain: "northwind.example",
      startsAt: now - DAY,
      endsAt: now + 10 * DAY,
    }),
    eng({ id: "e2", name: "Wreath", kind: "lab", status: "archived" }),
  ];
}

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  list = fixtures();
  m.vaultStatus.mockResolvedValue({ exists: true, unlocked: true });
  m.settingsGet.mockResolvedValue({ autoLockMinutes: 30, backupRetention: 14, machines: ["Kali (VM)"], attackerIp: "", listenerPort: "", kaliUser: "kali", windowsToolsDir: "~/tools/windows", linuxToolsDir: "~/tools/linux", fieldManualPath: "~/fm", nvdKeySet: false, reportName: "", reportEmail: "", reportOsid: "", reportMethodology: "", reportIntroduction: "", reportGuidesHidden: [] });
  m.backupsList.mockResolvedValue([]);
  m.engagementFolder.mockResolvedValue({ path: "/Users/op/Raven.noindex/lab", display: "~/Raven.noindex/lab", planned: true, missing: false });
  m.diskEncryption.mockResolvedValue("on");
  m.engagementsProgress.mockResolvedValue({});
  m.hostsList.mockResolvedValue([]);
  m.hopsList.mockResolvedValue([]);
  m.subnetsList.mockResolvedValue([]);
  m.tunnelsList.mockResolvedValue([]);
  m.engagementsList.mockImplementation(async () => list);
  m.engagementGet.mockImplementation(async (id) => {
    const e = list.find((x) => x.id === id);
    if (!e) throw new RavenError("not_found", "not found");
    return e;
  });
});

async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  const button = await screen.findByRole("button", { name: `Actions for ${name}` });
  await user.click(button);
  return { button, menu: await screen.findByRole("menu", { name: `Actions for ${name}` }) };
}

describe("engagement actions menu (design §4.4–4.6)", () => {
  it("every active card and past row has an actions button, and the card's name still opens it", async () => {
    const user = userEvent.setup();
    mount();
    const active = await screen.findByRole("region", { name: "Active" });
    // Exam sim 2 has the latest activity: it is the Resume box's, whose actions button is always shown (design §4.3).
    const resume = screen.getByRole("region", { name: "Resume" });
    expect(within(resume).getByRole("button", { name: "Actions for Exam sim 2" })).toHaveAttribute("aria-haspopup", "menu");
    expect(within(active).getByRole("button", { name: "Actions for Northwind external" })).toBeInTheDocument();
    const row = screen.getByRole("row", { name: /Wreath/ });
    expect(within(row).getByRole("button", { name: "Actions for Wreath" })).toBeInTheDocument();
    // The sixth column's header is there for screen readers.
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();

    await user.click(within(active).getByRole("link", { name: "Northwind external" }));
    expect(await screen.findByRole("main")).toBeInTheDocument();
  });

  it("the scope's full list and the sub-label keep their tooltips, the name's is on its text alone, and a click on the scope opens the card", async () => {
    const user = userEvent.setup();
    mount();
    const active = await screen.findByRole("region", { name: "Active" });
    const scope = within(active).getByText("203.0.113.0/24");
    expect(scope).toHaveAttribute("title", "203.0.113.0/24");
    expect(within(active).getByText("Northwind Traders")).toHaveAttribute("title", "Northwind Traders");
    expect(within(active).getByText("external only")).toHaveAttribute("title", "external only");
    // Not on the heading or the link, whose layer covers the card: there it would show over every span.
    const name = within(active).getByRole("heading", { name: "Northwind external" });
    expect(name).not.toHaveAttribute("title");
    expect(within(name).getByRole("link")).not.toHaveAttribute("title");
    expect(within(name).getByText("Northwind external")).toHaveAttribute("title", "Northwind external");

    await user.click(scope);
    expect(await screen.findByRole("main")).toBeInTheDocument();
    expect(screen.queryByTestId("app-root")).not.toBeInTheDocument();
  });

  it("offers Open, Edit…, Duplicate as new… and, past a rule, Archive; focuses the first, ↑↓ walk, and Esc only closes, back on the button", async () => {
    const user = userEvent.setup();
    mount();
    const { button, menu } = await openMenu(user, "Exam sim 2");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Open↵", "Edit…", "Duplicate as new…", "Archive"]);
    // The rule sits between Duplicate as new… and Archive (design §4.6).
    expect(within(menu).getByRole("separator").previousElementSibling).toBe(items[2]);
    expect(items[0]).toHaveAttribute("aria-keyshortcuts", "Enter");
    expect(items[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(items[1]).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(items[3]).toHaveFocus();

    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(button).toHaveFocus();
    // Esc did nothing else: still home, no dialog.
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Open, picked with Enter, opens the engagement", async () => {
    const user = userEvent.setup();
    mount();
    await openMenu(user, "Northwind external");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("main")).toBeInTheDocument();
    expect(screen.queryByTestId("app-root")).not.toBeInTheDocument();
  });

  it("Edit… opens the edit dialog on that engagement; closing it gives focus back to the button", async () => {
    const user = userEvent.setup();
    mount();
    const { button, menu } = await openMenu(user, "Northwind external");
    await user.click(within(menu).getByRole("menuitem", { name: "Edit…" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit engagement" });
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Northwind external");
    expect(within(dialog).getByLabelText("Client")).toHaveValue("Northwind Traders");
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await vi.waitFor(() => expect(button).toHaveFocus());
  });

  it("a past row's menu offers Unarchive in Archive's place", async () => {
    const user = userEvent.setup();
    mount();
    const { menu } = await openMenu(user, "Wreath");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open↵", "Edit…", "Duplicate as new…", "Unarchive"]);
  });

  it("a past row's menu opens Edit… without opening the engagement under it", async () => {
    const user = userEvent.setup();
    mount();
    const { menu } = await openMenu(user, "Wreath");
    // The click on the button didn't reach the row either.
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
    await user.click(within(menu).getByRole("menuitem", { name: "Edit…" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit engagement" });
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Wreath");
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
  });

  it("Duplicate as new… creates from the exam sim: kind, sub-label, scope and timebox length, named “<name> copy”, selected", async () => {
    const user = userEvent.setup();
    m.engagementCreate.mockImplementation(async (input) => eng({ id: "n1", ...input } as Engagement));
    mount();
    const { menu } = await openMenu(user, "Exam sim 2");
    await user.click(within(menu).getByRole("menuitem", { name: "Duplicate as new…" }));
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });
    const name = within(dialog).getByLabelText<HTMLInputElement>("Name");
    expect(name).toHaveValue("Exam sim 2 copy");
    expect(name).toHaveFocus();
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, "Exam sim 2 copy".length]);
    // Typing replaces the selected name.
    await user.keyboard("Exam sim 3");
    expect(name).toHaveValue("Exam sim 3");
    expect(within(dialog).getByRole("radio", { name: "Exam sim" })).toHaveAttribute("aria-checked", "true");
    // Not a timebox start, dates or domain: those belong to the retake.
    expect(within(dialog).getByLabelText("Timebox start")).toHaveValue("");
    expect(within(dialog).getByLabelText("Start date")).toHaveValue("");
    expect(within(dialog).getByLabelText("Domain")).toHaveValue("");

    await user.click(within(dialog).getByRole("button", { name: "Create engagement" }));
    await vi.waitFor(() => expect(m.engagementCreate).toHaveBeenCalledTimes(1));
    expect(m.engagementUpdate).not.toHaveBeenCalled();
    expect(m.engagementCreate.mock.calls[0]![0]).toEqual({
      name: "Exam sim 3",
      kind: "exam-sim",
      client: null,
      subLabel: "AD + 3 standalone",
      scopeCidrs: ["10.10.61.0/24", "10.10.10.5"],
      domain: null,
      startsAt: null,
      endsAt: null,
      timeboxStart: null,
      timeboxMinutes: 1440,
    });
  });

  it("Duplicate as new… from a client engagement copies its client, and from a past row works the same", async () => {
    const user = userEvent.setup();
    m.engagementCreate.mockImplementation(async (input) => eng({ id: "n1", ...input } as Engagement));
    mount();
    const { menu } = await openMenu(user, "Northwind external");
    await user.click(within(menu).getByRole("menuitem", { name: "Duplicate as new…" }));
    const dialog = await screen.findByRole("dialog", { name: "New engagement" });
    await user.click(within(dialog).getByRole("button", { name: "Create engagement" }));
    await vi.waitFor(() => expect(m.engagementCreate).toHaveBeenCalledTimes(1));
    expect(m.engagementCreate.mock.calls[0]![0]).toMatchObject({
      name: "Northwind external copy",
      kind: "client",
      client: "Northwind Traders",
      subLabel: "external only",
      scopeCidrs: ["203.0.113.0/24"],
      domain: null,
      startsAt: null,
      endsAt: null,
      timeboxMinutes: null,
    });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const past = await openMenu(user, "Wreath");
    await user.click(within(past.menu).getByRole("menuitem", { name: "Duplicate as new…" }));
    const again = await screen.findByRole("dialog", { name: "New engagement" });
    expect(within(again).getByLabelText("Name")).toHaveValue("Wreath copy");
    expect(within(again).getByRole("radio", { name: "Lab" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("app-root")).toBeInTheDocument();
  });
});
