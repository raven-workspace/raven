import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialDock } from "../features/credentials/CredentialDock/CredentialDock";
import { api } from "../lib/api";
import { makeQueryClient } from "../lib/queryClient";
import type { CredAttempt, Credential, Username } from "../types/credentials";
import type { Host } from "../types/host";
import type { Service } from "../types/service";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const host = (id: string, name: string, ip: string): Host => ({
  id, engagementId: "e1", name, ip, os: "windows", boardColumn: "information-gathering", boardManual: false,
  dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: "none", createdAt: 1, updatedAt: 1,
});
const H1 = host("h1", "dc01", "10.10.10.5");
const H2 = host("h2", "sql01", "10.10.10.6");
const svc = (id: string, hostId: string, port: number, nmapService: string): Service => ({
  id, hostId, port, protocol: "tcp", state: "open", nmapService, nmapVersion: null, confirmedProduct: null,
  confirmedVersion: null, confirmedEntryId: null, verdict: null, createdAt: 1, updatedAt: 1,
});
const SBH = new Map<string, Service[]>([
  ["h1", [svc("s1", "h1", 445, "microsoft-ds"), svc("s2", "h1", 22, "ssh")]],
  ["h2", [svc("s3", "h2", 1433, "ms-sql-s")]],
]);

const cred = (o: Partial<Credential> & { id: string }): Credential => ({
  engagementId: "e1", type: "password", username: "", domain: null, secret: "", hashType: null, scope: "domain",
  localHostId: null, sourceHostId: null, source: null, notes: null, crackStatus: null, crackedFrom: null,
  fromSecretId: null, createdAt: 1, updatedAt: 1, ...o,
});
const attempt = (o: Partial<CredAttempt> & { id: string }): CredAttempt => ({
  engagementId: "e1", credId: "c1", usernameId: null, hostId: "h2", service: "mssql", port: null, result: "valid",
  authMode: "domain", detail: null, logEntryId: null, at: 1000, ...o,
});

const PW = cred({ id: "c1", username: "jsmith", domain: "CORP", secret: "Winter2024!", source: "lsass" });
const NT_SECRET = "8846f7eaee8fb117ad06bdd830b7586c";
const NT = cred({ id: "h", type: "hash", username: "svc", domain: "CORP", secret: NT_SECRET, hashType: "NTLM", crackStatus: "uncracked" });

interface Seed {
  cred: Credential;
  attempts?: CredAttempt[];
  usernames?: Username[];
  all?: Credential[];
}

function mount(seed: Seed) {
  const handlers = { onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), onCracked: vi.fn() };
  m.engagementGet.mockResolvedValue({ id: "e1", domain: null } as never);
  m.checklistList.mockResolvedValue([]);
  m.checklistPut.mockResolvedValue([]);
  m.credentialConvertToAccess.mockResolvedValue(seed.cred as never);
  const ui = render(
    <QueryClientProvider client={makeQueryClient()}>
      <CredentialDock
        eid="e1"
        cred={seed.cred}
        all={seed.all ?? [seed.cred]}
        creds={seed.all ?? [seed.cred]}
        hosts={[H1, H2]}
        servicesByHost={SBH}
        attempts={seed.attempts ?? []}
        usernames={seed.usernames ?? []}
        {...handlers}
      />
    </QueryClientProvider>,
  );
  return { ...ui, ...handlers };
}

const codeMatching = (re: RegExp) => (_: string, el: Element | null) => el?.tagName === "CODE" && re.test(el.textContent ?? "");
async function pick(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  await user.click(within(screen.getByRole("dialog")).getByLabelText(label));
  await user.click(await screen.findByRole("option", { name: option }));
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

describe("credential dock", () => {
  it("header shows the name, the state chip, Edit, Delete and Close; the secret row shows type · scope and the masked secret", () => {
    mount({ cred: PW });
    const header = screen.getByTestId("dock-header");
    expect(within(header).getByText("CORP\\jsmith")).toBeInTheDocument();
    expect(within(header).getByText("untested")).toBeInTheDocument();
    for (const name of ["Edit CORP\\jsmith", "Delete CORP\\jsmith", "Close credential"]) {
      expect(within(header).getByRole("button", { name })).toBeInTheDocument();
    }
    const secret = screen.getByTestId("dock-secret");
    expect(within(secret).getByTestId("dock-kind")).toHaveTextContent("password·domain");
    expect(within(secret).getByText("••••••••")).toBeInTheDocument();
    for (const name of ["Reveal secret for CORP\\jsmith", "Copy secret for CORP\\jsmith"]) {
      expect(within(secret).getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("a local credential's secret row names its host", () => {
    mount({ cred: cred({ id: "l2", username: "forge_db", secret: "s3cret", scope: "local", localHostId: "h1" }) });
    expect(screen.getByTestId("dock-kind")).toHaveTextContent("password·local on dc01");
    expect(screen.getByTestId("dock-facts").textContent).not.toMatch(/Scope|local/);
  });

  it("state chip shows only the level; where it works is listed once, under Works on", () => {
    mount({ cred: PW, attempts: [attempt({ id: "a1" }), attempt({ id: "a2", hostId: "h1", service: "smb" })] });
    const header = screen.getByTestId("dock-header");
    expect(within(header).getByText("valid")).toBeInTheDocument();
    expect(header.textContent).not.toMatch(/sql01|dc01|\+1/);
    expect(screen.getByText(/sql01 MSSQL/)).toBeInTheDocument();
  });

  it("a later failure or a service the host no longer has removes it from works on", () => {
    const later = [attempt({ id: "a1", at: 1000 }), attempt({ id: "a2", result: "failed", at: 2000 })];
    const { unmount } = mount({ cred: PW, attempts: later });
    expect(within(screen.getByTestId("dock-header")).queryByText(/^valid$/)).not.toBeInTheDocument();
    expect(screen.getByText("nothing yet")).toBeInTheDocument();
    unmount();
    // WinRM is not open on either host, so a valid winrm attempt is not a live cell.
    mount({ cred: PW, attempts: [attempt({ id: "a3", hostId: "h1", service: "winrm" })] });
    expect(screen.getByText("nothing yet")).toBeInTheDocument();
    expect(within(screen.getByTestId("dock-header")).queryByText(/^valid$/)).not.toBeInTheDocument();
  });

  it("password reuse is listed under Reused on, never as a valid result under Works on or in the state chip", () => {
    const zoe = cred({ id: "cj", username: "zoe", secret: "Winter2024!", scope: "local", localHostId: "h1" });
    const reuse = attempt({ id: "r", credId: "cj", service: "other", authMode: "local", detail: "password reuse" });
    const { unmount } = mount({ cred: zoe, attempts: [reuse] });
    const facts = screen.getByTestId("dock-facts");
    expect(within(facts).getByText("Reused on")).toHaveClass("credential-dock__fact-label");
    expect(within(facts).getByText("sql01")).toHaveAttribute("title", "same password, reused on sql01");
    expect(within(facts).getByText("nothing yet")).toBeInTheDocument();
    expect(facts.textContent).not.toMatch(/OTHER/i);
    expect(within(screen.getByTestId("dock-header")).queryByText(/^valid$/)).not.toBeInTheDocument();
    unmount();
    // A real result on another service is no reuse, and no matrix cell either.
    mount({ cred: zoe, attempts: [attempt({ id: "o", credId: "cj", service: "other", authMode: "local" })] });
    expect(screen.queryByText("Reused on")).not.toBeInTheDocument();
  });

  it("facts list source and works on, one line per cell; scope isn't repeated", () => {
    const { unmount } = mount({ cred: PW, attempts: [attempt({ id: "a1" })] });
    const facts = screen.getByTestId("dock-facts");
    expect(within(facts).getByText("lsass")).toBeInTheDocument();
    expect(within(facts).getByText("sql01 MSSQL")).toHaveAttribute("title", "sql01 MSSQL");
    expect(within(facts).queryByText("Scope")).not.toBeInTheDocument();
    unmount();
    mount({ cred: PW });
    expect(screen.getByText("nothing yet")).toBeInTheDocument();
  });

  it("a local credential whose host was deleted reads local (host deleted) in the secret row", () => {
    mount({ cred: cred({ id: "l1", username: "administrator", secret: "Local-1", scope: "local", localHostId: null }) });
    expect(screen.getByTestId("dock-kind")).toHaveTextContent("password·local (host deleted)");
  });

  it("a credential with no work tabs shows its facts and no tabs", () => {
    mount({ cred: cred({ id: "m1", type: "ticket", username: "admin", domain: "CORP", secret: "ticket-data", source: "rubeus" }) });
    const facts = screen.getByTestId("dock-facts");
    for (const label of ["Source", "Works on"]) expect(within(facts).getByText(label)).toHaveClass("credential-dock__fact-label");
    expect(within(facts).getByText("rubeus")).toBeInTheDocument();
    expect(within(facts).getByText("nothing yet")).toBeInTheDocument();
  });

  it("an uncracked NTLM hash opens on the Crack tab with masked commands; copy has the real hash", async () => {
    const user = userEvent.setup();
    mount({ cred: NT });
    expect(screen.getByRole("tab", { name: "Crack" })).toHaveAttribute("aria-selected", "true");
    const pane = await screen.findByRole("tabpanel", { name: "Crack" });
    expect(within(pane).getByText(codeMatching(/hashcat -m 1000 /))).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(NT_SECRET);
    await user.click(within(pane).getByRole("button", { name: "Copy hashcat command" }));
    expect(await navigator.clipboard.readText()).toBe(`hashcat -m 1000 '${NT_SECRET}' /usr/share/wordlists/rockyou.txt`);
  });

  it("a hash containing a quote is never in the DOM unrevealed", async () => {
    mount({ cred: cred({ id: "h", type: "hash", username: "jsmith", secret: "$6$sa'lt$abcdefgh", crackStatus: "uncracked" }) });
    const pane = await screen.findByRole("tabpanel", { name: "Crack" });
    expect(within(pane).getByText(codeMatching(/hashcat -m 1800/))).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("sa'lt");
    expect(document.body.textContent).not.toContain("abcdefgh");
  });

  it("Record plaintext opens the crack dialog and reports the new password", async () => {
    const user = userEvent.setup();
    const newPw = cred({ id: "p", username: "svc", domain: "CORP", secret: "Summer25!" });
    m.credentialCrack.mockResolvedValue(newPw);
    const { onCracked } = mount({ cred: NT });
    await user.click(await screen.findByRole("button", { name: "Record plaintext" }));
    const dlg = await screen.findByRole("dialog");
    await user.type(within(dlg).getByLabelText("Plaintext"), "Summer25!");
    await user.click(within(dlg).getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(onCracked).toHaveBeenCalledWith(newPw));
    expect(m.credentialCrack).toHaveBeenCalledWith("h", "Summer25!");
  });

  it("Mark uncrackable, then Reset", async () => {
    const user = userEvent.setup();
    m.credentialSetCrackStatus.mockImplementation(async (id, status) => ({ ...NT, id, crackStatus: status }));
    const { rerender } = mount({ cred: NT });
    await user.click(await screen.findByRole("button", { name: "Mark uncrackable" }));
    expect(m.credentialSetCrackStatus).toHaveBeenCalledWith("h", "uncrackable");
    // The list refreshes the credential; the dock then offers Reset.
    rerender(
      <QueryClientProvider client={makeQueryClient()}>
        <CredentialDock eid="e1" cred={{ ...NT, crackStatus: "uncrackable" }} all={[NT]} creds={[NT]} hosts={[H1, H2]} servicesByHost={SBH}
          attempts={[]} usernames={[]} onClose={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onCracked={vi.fn()} />
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Reset" }));
    expect(m.credentialSetCrackStatus).toHaveBeenLastCalledWith("h", "uncracked");
  });

  it("Test lists one masked nxc command per service and auth mode; Copy has the real secret", async () => {
    const user = userEvent.setup();
    mount({ cred: PW });
    const pane = await screen.findByRole("tabpanel", { name: "Test" });
    expect(within(pane).queryByRole("listitem")).not.toBeInTheDocument();
    expect(within(pane).queryByRole("button", { name: /^Done/ })).not.toBeInTheDocument();
    const shown = within(pane).getAllByText(codeMatching(/^nxc /)).map((el) => el.textContent?.split(" ")[1]);
    expect(shown).toEqual(["smb", "smb", "mssql", "mssql", "ssh"]);
    expect(pane).toHaveTextContent("••••••••");
    await user.click(within(pane).getByRole("button", { name: "Copy smb domain command" }));
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain("Winter2024!");
    expect(copied).toContain("nxc smb 10.10.10.5");
    expect(document.body).not.toHaveTextContent("Winter2024!");
  });

  it("Shares targets every SMB host, the ones it already works on included", async () => {
    const user = userEvent.setup();
    mount({ cred: PW, attempts: [attempt({ id: "a1", hostId: "h1", service: "smb" })] });
    await user.click(screen.getByRole("tab", { name: "Shares" }));
    const pane = await screen.findByRole("tabpanel", { name: "Shares" });
    // One per auth mode, each on dc01, where it already works.
    expect(within(pane).getAllByText(codeMatching(/^nxc smb 10\.10\.10\.5 .*--shares/))).toHaveLength(2);
  });

  it("a ticket shows facts only, full width", () => {
    mount({ cred: cred({ id: "t", type: "ticket", username: "svc", secret: "doIF..." }) });
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByText("Source")).toBeInTheDocument();
  });

  it("a placeholder secret shows 'no secret' and Convert to access-only", async () => {
    const user = userEvent.setup();
    mount({ cred: cred({ id: "c1", username: "guest", domain: "CORP", secret: "none" }) });
    const secret = screen.getByTestId("dock-secret");
    expect(within(secret).getByText("no secret")).toBeInTheDocument();
    expect(within(secret).queryByRole("button", { name: /^(Reveal|Copy)/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Convert to access-only" }));
    const dlg = await screen.findByRole("dialog");
    await user.click(within(dlg).getByRole("button", { name: "Convert" }));
    expect(await within(dlg).findByText("Choose a host")).toBeInTheDocument();
    expect(m.credentialConvertToAccess).not.toHaveBeenCalled();
    await pick(user, "Access on host", "dc01");
    await pick(user, "Access level", "admin");
    await user.type(within(dlg).getByLabelText("Access via"), "null session");
    await user.click(within(dlg).getByRole("button", { name: "Convert" }));
    await waitFor(() => expect(m.credentialConvertToAccess).toHaveBeenCalledWith("c1", { hostId: "h1", level: "admin", via: "null session" }));
  });

  it("Close deselects", async () => {
    const user = userEvent.setup();
    const { onClose } = mount({ cred: PW });
    await user.click(screen.getByRole("button", { name: "Close credential" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Esc inside the dock closes it, but not from a field or with a dialog open", async () => {
    const user = userEvent.setup();
    const { onClose } = mount({ cred: NT });
    // A focused icon button would have its tooltip consume the first Esc; the tab has none.
    screen.getByRole("tab", { name: "Crack" }).focus();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Record plaintext" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Esc from a text field inside the dock leaves it open", async () => {
    const user = userEvent.setup();
    const { onClose } = mount({ cred: NT });
    // The dock draws no field of its own outside its dialogs; any field in it must keep Esc for itself.
    const field = document.createElement("input");
    field.type = "text";
    screen.getByRole("region", { name: "Credential" }).append(field);
    field.focus();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    field.remove();
  });
});
