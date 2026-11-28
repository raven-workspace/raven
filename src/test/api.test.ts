import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const { FakeChannel } = vi.hoisted(() => ({
  FakeChannel: class {
    constructor(public onmessage: (message: ArrayBuffer) => void) {}
  },
}));
type FakeChannel = InstanceType<typeof FakeChannel>;
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args), Channel: FakeChannel }));

const openUrl = vi.fn();
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (...args: unknown[]) => openUrl(...args) }));

import { api, obsidianUrl } from "../lib/api";
import { RavenError } from "../types/errors";

describe("openObsidian", () => {
  it("names the vault by the last folder of the Field Manual path and drops .md from the file", () => {
    expect(obsidianUrl("/Users/k/Vaults/Field Manual/", "02-Cards/AD/Kerberos & Co.md")).toBe(
      "obsidian://open?vault=Field%20Manual&file=02-Cards%2FAD%2FKerberos%20%26%20Co",
    );
    expect(obsidianUrl("C:\\Vaults\\fm", "a.md")).toBe("obsidian://open?vault=fm&file=a");
  });

  it("reads the setting and opens the obsidian URL", async () => {
    invoke.mockResolvedValueOnce({ fieldManualPath: "/v/fm" });
    openUrl.mockResolvedValueOnce(undefined);
    await api.openObsidian("x/y.md");
    expect(invoke).toHaveBeenCalledWith("settings_get", undefined);
    expect(openUrl).toHaveBeenCalledWith("obsidian://open?vault=fm&file=x%2Fy");
  });
});

describe("api", () => {
  beforeEach(() => invoke.mockReset());

  it("maps rejection to RavenError", async () => {
    invoke.mockRejectedValueOnce({ code: "wrong_password", message: "x" });
    const err = await api.vaultUnlock("p").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RavenError);
    expect(err).toBeInstanceOf(Error);
    expect((err as RavenError).code).toBe("wrong_password");
    expect((err as RavenError).message).toBe("x");
    expect(invoke).toHaveBeenCalledWith("vault_unlock", { password: "p" });
  });

  it("keeps the field of a validation error", async () => {
    invoke.mockRejectedValueOnce({ code: "validation", message: "bad cidr", field: "scopeCidrs" });
    const err = (await api.engagementCreate({ name: "x", kind: "lab" }).catch((e: unknown) => e)) as RavenError;
    expect(err.code).toBe("validation");
    expect(err.field).toBe("scopeCidrs");
  });

  it("wraps non-AppError rejections as io errors", async () => {
    invoke.mockRejectedValueOnce("boom");
    const err = (await api.vaultStatus().catch((e: unknown) => e)) as RavenError;
    expect(err).toBeInstanceOf(RavenError);
    expect(err.code).toBe("io");
    expect(err.message).toBe("boom");
  });

  it("passes camelCase args to snake_case commands", async () => {
    invoke.mockResolvedValue(null);
    await api.engagementUpdate("e1", { name: "n", kind: "client" });
    expect(invoke).toHaveBeenCalledWith("engagement_update", { id: "e1", input: { name: "n", kind: "client" } });
    await api.engagementSetStatus("e1", "archived");
    expect(invoke).toHaveBeenCalledWith("engagement_set_status", { id: "e1", status: "archived" });
    await api.settingsUpdate({ autoLockMinutes: 10 });
    expect(invoke).toHaveBeenCalledWith("settings_update", { patch: { autoLockMinutes: 10 } });
    await api.backupRestore("f.db");
    expect(invoke).toHaveBeenCalledWith("backup_restore", { file: "f.db" });
    await api.backupRestoreLocked("f.db", "pw");
    expect(invoke).toHaveBeenCalledWith("backup_restore_locked", { file: "f.db", password: "pw" });
  });

  it("wraps the host commands", async () => {
    invoke.mockResolvedValue(null);
    await api.hostsList("e1");
    expect(invoke).toHaveBeenCalledWith("hosts_list", { engagementId: "e1" });
    await api.hostCreate("e1", { name: "web", ip: "10.0.0.5" });
    expect(invoke).toHaveBeenCalledWith("host_create", { engagementId: "e1", input: { name: "web", ip: "10.0.0.5" } });
    await api.hostUpdate("h1", { name: "web2" });
    expect(invoke).toHaveBeenCalledWith("host_update", { id: "h1", input: { name: "web2" } });
    await api.hostMove("h1", "privilege-escalation");
    expect(invoke).toHaveBeenCalledWith("host_move", { id: "h1", column: "privilege-escalation" });
    await api.hostDelete("h1");
    expect(invoke).toHaveBeenCalledWith("host_delete", { id: "h1" });
  });
});

describe("terminal api", () => {
  beforeEach(() => invoke.mockReset());

  it("writes raw bytes with the session named in a header", async () => {
    invoke.mockResolvedValueOnce(null);
    const bytes = new Uint8Array([0x6c, 0x73, 0x0d]);
    await api.terminalWrite("s1", bytes);
    expect(invoke).toHaveBeenCalledWith("terminal_write", bytes, { headers: { "raven-session": "s1" } });
  });

  it("resizes and closes by session id", async () => {
    invoke.mockResolvedValue(null);
    await api.terminalResize("s1", 120, 30);
    await api.terminalClose("s1");
    expect(invoke).toHaveBeenCalledWith("terminal_resize", { sessionId: "s1", cols: 120, rows: 30 });
    expect(invoke).toHaveBeenCalledWith("terminal_close", { sessionId: "s1" });
  });

  it("attaches with a channel that hands each batch over as bytes", async () => {
    invoke.mockResolvedValueOnce({ id: "s1" });
    const got: number[][] = [];
    await api.terminalAttach("s1", (bytes) => got.push([...bytes]));
    const [cmd, args] = invoke.mock.calls[0] as [string, { sessionId: string; onOutput: FakeChannel }];
    expect(cmd).toBe("terminal_attach");
    expect(args.sessionId).toBe("s1");
    args.onOutput.onmessage(new Uint8Array([104, 105]).buffer);
    expect(got).toEqual([[104, 105]]);
  });

  it("spawns with ids, a size and an output channel, and nothing else", async () => {
    invoke.mockResolvedValueOnce({ id: "s1" });
    await api.terminalSpawn("e1", null, 80, 24, () => {});
    const [cmd, args] = invoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(cmd).toBe("terminal_spawn");
    expect(Object.keys(args).sort()).toEqual(["cols", "engagementId", "hostId", "onOutput", "rows"]);
    expect(args).toMatchObject({ engagementId: "e1", hostId: null, cols: 80, rows: 24 });
  });
});
