import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { renderHook, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FactsColumn } from "../features/hosts/facts/FactsColumn/FactsColumn";
import { hostCredentialCounts } from "../features/hosts/facts/HostCredentialsFacts/HostCredentialsFacts";
import { useRuledOut } from "../features/notes/queries";
import { useServiceMutations } from "../features/services/queries";
import { api } from "../lib/api";
import { makeQueryClient } from "../lib/queryClient";
import type { AccessGrant, CredAttempt } from "../types/credentials";
import type { Host } from "../types/host";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const H1: Host = {
  id: "h1", engagementId: "e1", name: "dc01", ip: "10.10.10.5", os: "windows", boardColumn: "vulnerability-detection",
  boardManual: false, dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false,
  access: "none", createdAt: 1, updatedAt: 1,
};

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  m.servicesList.mockResolvedValue([]);
  m.logList.mockResolvedValue([]);
  m.hostIdentityGet.mockResolvedValue(null);
  m.vectorsList.mockResolvedValue([]);
  m.checklistList.mockResolvedValue([]);
  m.servicesListEngagement.mockResolvedValue([]);
  m.credentialsList.mockResolvedValue([]);
  m.usernamesList.mockResolvedValue([]);
  m.accessGrantsList.mockResolvedValue([]);
  m.credAttemptsList.mockResolvedValue([]);
  m.hostsList.mockResolvedValue([H1]);
});

const column = (host: Host, variant: "column" | "stacked", qc: QueryClient) => (
  <QueryClientProvider client={qc}>
    <MemoryRouter>
      <FactsColumn engagementId="e1" host={host} variant={variant} />
    </MemoryRouter>
  </QueryClientProvider>
);
const mountColumn = (variant: "column" | "stacked", host: Host = H1) => {
  const qc = makeQueryClient();
  const view = render(column(host, variant, qc));
  return { ...view, setHost: (next: Host) => view.rerender(column(next, variant, qc)) };
};

const ORDER = ["Coverage", "Services", "Host Credentials", "Who am I", "Privesc vectors", "Other accounts"];
const BEFORE = ["Coverage", "Services", "Host Credentials"];
const AFTER = ["Who am I", "Privesc vectors", "Other accounts"];
const order = () => [...screen.getByRole("region", { name: "Facts" }).querySelectorAll(":scope > section")].map((g) => g.getAttribute("aria-label"));
const toggle = (name: string) => screen.getByRole("region", { name }).querySelector<HTMLButtonElement>("button.fact-group__toggle")!;
const openGroups = () => ORDER.filter((name) => toggle(name).getAttribute("aria-expanded") === "true");

describe("FactsColumn variants", () => {
  it("column opens the current phase's groups; the others stay folded", async () => {
    mountColumn("column");
    const services = await screen.findByRole("button", { name: /Services/ });
    expect(services).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /Who am I/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("stacked folds every group", async () => {
    mountColumn("stacked");
    await screen.findByRole("button", { name: /Services/ });
    expect(screen.queryAllByRole("button", { expanded: true })).toHaveLength(0);
  });
});

describe("FactsColumn order and phase (design §2.2, RAV-272)", () => {
  it("before a foothold: one order, with Coverage, Services and Host Credentials open", async () => {
    mountColumn("column");
    await screen.findByRole("button", { name: /Services/ });
    expect(order()).toEqual(ORDER);
    expect(openGroups()).toEqual(BEFORE);
  });

  it.each(["user", "root"] as const)("after a foothold (%s): the same order, with Who am I, Privesc vectors and Other accounts open", async (access) => {
    mountColumn("column", { ...H1, access });
    await screen.findByRole("button", { name: /Services/ });
    expect(order()).toEqual(ORDER);
    expect(openGroups()).toEqual(AFTER);
  });

  it("getting a foothold changes which groups are open and moves none of them", async () => {
    const view = mountColumn("column");
    await screen.findByRole("button", { name: /Services/ });
    const before = ORDER.map((name) => screen.getByRole("region", { name }));
    view.setHost({ ...H1, access: "user" });
    expect(order()).toEqual(ORDER);
    // The same nodes, not new ones in the same places: nothing was unmounted or moved.
    expect(ORDER.map((name) => screen.getByRole("region", { name }))).toEqual(before);
    expect(openGroups()).toEqual(AFTER);
    view.setHost({ ...H1, access: "none" });
    expect(openGroups()).toEqual(BEFORE);
  });

  it("a group opened or folded by hand keeps that state across the phase change; the phase sets only the others", async () => {
    const user = userEvent.setup();
    const view = mountColumn("column");
    await screen.findByRole("button", { name: /Services/ });
    await user.click(toggle("Coverage"));
    await user.click(toggle("Who am I"));
    expect(openGroups()).toEqual(["Services", "Host Credentials", "Who am I"]);
    view.setHost({ ...H1, access: "user" });
    // Coverage stays folded and Who am I open, by hand; Services and Host Credentials fold, the other two open.
    expect(openGroups()).toEqual(["Who am I", "Privesc vectors", "Other accounts"]);
    expect(toggle("Coverage")).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle("Who am I"));
    view.setHost({ ...H1, access: "none" });
    // Back before a foothold: Coverage still folded and Who am I now folded, both by hand.
    expect(openGroups()).toEqual(["Services", "Host Credentials"]);
    expect(order()).toEqual(ORDER);
  });

  it("stacked: every group folded in both phases, in the same order", async () => {
    const view = mountColumn("stacked");
    await screen.findByRole("button", { name: /Services/ });
    expect(openGroups()).toEqual([]);
    view.setHost({ ...H1, access: "root" });
    expect(openGroups()).toEqual([]);
    expect(order()).toEqual(ORDER);
  });
});

describe("hostCredentialCounts", () => {
  const at = (id: string, usernameId: string | null, result: CredAttempt["result"]): CredAttempt => ({
    id, engagementId: "e1", credId: `c-${id}`, usernameId, hostId: "h1", service: "smb", port: 445, result, authMode: "domain",
    detail: null, logEntryId: null, at: 1,
  });
  const grant = (id: string, usernameId: string, hostId = "h1"): AccessGrant => ({
    id, engagementId: "e1", usernameId, hostId, level: "user", via: "ssh key", logEntryId: null, at: 1,
  });

  it("a grant for a username that already has a working result here counts once", () => {
    const got = hostCredentialCounts(H1, [], [], [at("a", "u1", "valid")], [grant("g1", "u1")]);
    expect(got.works).toBe(1);
  });
  it("a grant for another username, or on another host, still counts", () => {
    const got = hostCredentialCounts(H1, [], [], [at("a", "u1", "admin")], [grant("g1", "u2"), grant("g2", "u1", "h2")]);
    expect(got.works).toBe(2);
  });
  it("failed and errored results do not work", () => {
    expect(hostCredentialCounts(H1, [], [], [at("a", "u1", "failed"), at("b", "u2", "errored")], [grant("g1", "u1")]).works).toBe(1);
  });
});

describe("service delete refreshes ruled-out items", () => {
  it("refetches the ruled-out list its dead-end verdict wrote to", async () => {
    m.serviceDelete.mockResolvedValue(null);
    m.ruledOutList.mockResolvedValue([]);
    const qc: QueryClient = makeQueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => {
      useRuledOut("e1");
      return useServiceMutations("e1", "h1");
    }, { wrapper });
    await waitFor(() => expect(m.ruledOutList).toHaveBeenCalledTimes(1));
    result.current.remove.mutate("s1");
    await waitFor(() => expect(m.ruledOutList).toHaveBeenCalledTimes(2));
  });
});
