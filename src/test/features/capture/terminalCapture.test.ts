// Capture (docs/specs/terminal.md §7, RAV-84), through the store: finished commands queued as Rust queues them
// (the fake terminal), filed by the webview's Capture, and the Log, services and capture store read back after.
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeTerminal, type FakeFinished } from "../../../audit/fakeTerminal";
import { drainCaptured, OUTPUT_CUT_SHORT, sessionEnded, setCaptureOn, undoCaptured } from "../../../features/capture/terminalCapture";
import { resetSessionVariables, variablesFor } from "../../../features/capture/sessionVariables";
import { filedAs, useCaptureStore, type CaptureEvent } from "../../../features/capture/useCaptureStore";
import { useSaveSummaryStore } from "../../../features/capture/useSaveSummaryStore";
import { EXTRACTION_FAILED } from "../../../features/log/entryChange";
import { interpretEntry } from "../../../features/capture/extraction";
import { RavenError } from "../../../types/errors";
import type { CaughtShell } from "../../../types/terminal";
import { fake, resetFake } from "../../support/fakeStore";
import sudoL from "../../fixtures/interpret/sudo-l.txt?raw";

vi.mock("../../../lib/api", () => import("../../../audit/fakeApi"));
// The real interpreters, with a seam to make one throw as a parser bug would.
vi.mock("../../../features/capture/extraction", async (actual) => {
  const real = await actual<typeof import("../../../features/capture/extraction")>();
  return { ...real, interpretEntry: vi.fn(real.interpretEntry) };
});

const NMAP = [
  "Starting Nmap 7.94",
  "Nmap scan report for 192.0.2.20",
  "PORT    STATE SERVICE",
  "22/tcp  open  ssh",
  "80/tcp  open  http",
  "445/tcp open  microsoft-ds",
].join("\n");

let qc: QueryClient;

beforeEach(() => {
  resetFake();
  qc = new QueryClient();
  useCaptureStore.getState().reset();
  useSaveSummaryStore.getState().close();
  resetSessionVariables();
});

/** The forge lab: forge (192.0.2.20) and web02, and a session pinned to forge. */
async function seed() {
  const eng = await fake.engagementCreate({ name: "Forge lab", kind: "lab", scopeCidrs: ["192.0.2.0/24"] });
  const forge = await fake.hostCreate(eng.id, { name: "forge", ip: "192.0.2.20" });
  const web = await fake.hostCreate(eng.id, { name: "web02", ip: "192.0.2.21" });
  const session = await fake.terminalSpawn(eng.id, forge.id, 80, 24, () => {});
  return { eng, forge, web, session };
}

/** Finishes each command in the session and lets Capture take them; returns what it recorded. */
async function run(sessionId: string, ...commands: FakeFinished[]): Promise<CaptureEvent[]> {
  const ids = commands.map((c) => fakeTerminal.finish(sessionId, c));
  await drainCaptured(qc);
  return ids.map((id) => useCaptureStore.getState().events.find((e) => e.commandId === id)!);
}

describe("Capture", () => {
  it("files `nmap -p- $RHOST` in a forge session on forge, with the services its output proves", async () => {
    const { eng, forge, session } = await seed();
    const [event] = await run(session.id, { command: "nmap -p- $RHOST", output: `\n${NMAP}\n` });
    const log = await fake.logList(eng.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: "command", hostIds: [forge.id], title: expect.any(String), observations: null });
    expect(log[0]!.content).toEqual({ kind: "command", blocks: [{ command: "nmap -p- $RHOST", output: NMAP, shell: "kali@kali" }] });
    expect((await fake.servicesList(forge.id)).map((s) => s.port).sort((a, b) => a - b)).toEqual([22, 80, 445]);
    expect(event).toMatchObject({ outcome: "filed", entryId: log[0]!.id, hostIds: [forge.id], sessionId: session.id, engagementId: eng.id, error: null });
    expect(event!.outcome === "filed" && event!.summary?.counts.join(" ")).toMatch(/3 services/);
    // The pane marks the three port lines, as printed (after the blank line nmap began with), not the chatter around
    // them (design spec §2.3, RAV-140): three services, three marks.
    expect(event).toMatchObject({ lines: [4, 5, 6] });
    expect(filedAs(useCaptureStore.getState().events, event!.commandId)).toBe(log[0]!.id);
    // The terminal pane says what Capture filed (RAV-130), so no save summary toast pops up.
    expect(useSaveSummaryStore.getState().current).toBeNull();
  });

  it("files a CIDR sweep from a forge session at engagement level", async () => {
    const { eng, session } = await seed();
    const [event] = await run(session.id, { command: "nxc smb 192.0.2.0/24", output: "SMB 192.0.2.20 445 FORGE [*] Windows" });
    const log = await fake.logList(eng.id);
    expect(log.map((e) => e.hostIds)).toEqual([[]]);
    // Filed, but nothing was filed from its output: no line gets a mark.
    expect(event).toMatchObject({ outcome: "filed", hostIds: [], lines: [] });
  });

  it("reports the line a working pair was filed from, not the banner or a result on a host Raven doesn't have", async () => {
    const { session } = await seed();
    const spray = [
      "SMB 192.0.2.20 445 FORGE [*] Windows Server 2019 (name:FORGE) (domain:corp.lan)",
      "SMB 192.0.2.20 445 FORGE [+] corp.lan\\zoe:Winter2026! (Pwn3d!)",
      "SMB 192.0.2.99 445 OTHER [-] corp.lan\\zoe:Winter2026! STATUS_LOGON_FAILURE",
    ].join("\n");
    const [nxc] = await run(session.id, { command: "nxc smb 192.0.2.0/24 -u zoe -p 'Winter2026!'", output: spray });
    expect(nxc).toMatchObject({ outcome: "filed", lines: [1] });
  });

  describe("marks only the lines whose fact this run added or changed (RAV-336)", () => {
    const counts = (e: CaptureEvent | undefined) => (e?.outcome === "filed" ? e.summary?.counts.join(" ") : "");

    it("the same nmap twice: the first run marks its port lines, the second none, with \"Nothing new\"", async () => {
      const { session } = await seed();
      const [first, second] = await run(session.id, { command: "nmap -p- $RHOST", output: NMAP }, { command: "nmap -p- $RHOST", output: NMAP });
      expect(first).toMatchObject({ outcome: "filed", lines: [3, 4, 5] });
      expect(counts(first)).toMatch(/3 services/);
      expect(second).toMatchObject({ outcome: "filed", lines: [] });
      expect(counts(second)).toBe("Nothing new: already recorded");
    });

    it("a second scan that finds one new port marks only that port's line", async () => {
      const { session } = await seed();
      const three = NMAP.split("\n").slice(0, -1).join("\n");
      const [, second] = await run(session.id, { command: "nmap -p- $RHOST", output: three }, { command: "nmap -p- $RHOST", output: NMAP });
      expect(second).toMatchObject({ outcome: "filed", lines: [5] });
      expect(counts(second)).toMatch(/^1 service updated on forge\b/);
    });

    it("a re-run that changes a service's version marks that service's line", async () => {
      const { session } = await seed();
      const scan = (ssh: string) =>
        ["Nmap scan report for 192.0.2.20", "PORT   STATE SERVICE VERSION", `22/tcp open  ssh     ${ssh}`, "80/tcp open  http    Apache httpd 2.4.52"].join("\n");
      const [first, second] = await run(session.id, { command: "nmap -sV $RHOST", output: scan("OpenSSH 8.9p1") }, { command: "nmap -sV $RHOST", output: scan("OpenSSH 9.6p1") });
      expect(first).toMatchObject({ outcome: "filed", lines: [2, 3] });
      expect(second).toMatchObject({ outcome: "filed", lines: [2] });
      expect(counts(second)).toMatch(/^1 service updated on forge$/);
    });

    it("dumped credentials: the second dump of the same hashes marks none", async () => {
      const { session } = await seed();
      const dump = ["[*] Dumping local SAM hashes (uid:rid:lmhash:nthash)", "omar:1002:aad3b435b51404eeaad3b435b51404ee:00040004000400040004000400040004:::"].join("\n");
      const command = "impacket-secretsdump corp.lan/admin:Synth01!@192.0.2.20";
      const [first, second] = await run(session.id, { command, output: dump }, { command, output: dump });
      expect(first).toMatchObject({ outcome: "filed", lines: [1] });
      expect(second).toMatchObject({ outcome: "filed", lines: [] });
    });

    it("a crack: the second crack of the same hash marks none", async () => {
      const { session } = await seed();
      const dump = ["[*] Dumping local SAM hashes (uid:rid:lmhash:nthash)", "omar:1002:aad3b435b51404eeaad3b435b51404ee:00040004000400040004000400040004:::"].join("\n");
      const crack = { command: "hashcat -m 1000 h.txt --show", output: "00040004000400040004000400040004:Omar2026!" };
      const [, first, second] = await run(session.id, { command: "impacket-secretsdump corp.lan/admin:Synth01!@192.0.2.20", output: dump }, crack, crack);
      expect(first).toMatchObject({ outcome: "filed", lines: [0] });
      expect(second).toMatchObject({ outcome: "filed", lines: [] });
    });

    it("usernames: a second kerbrute run that finds the same user marks none", async () => {
      const { session } = await seed();
      const kerbrute = { command: "kerbrute userenum -d corp.lan --dc 192.0.2.20 users.txt", output: "2026/01/01 00:00:01 >  [+] VALID USERNAME:\tzoe@corp.lan" };
      const [first, second] = await run(session.id, kerbrute, kerbrute);
      expect(first).toMatchObject({ outcome: "filed", lines: [0] });
      expect(second).toMatchObject({ outcome: "filed", lines: [] });
    });

    it("an nxc spray: a second run with the same results marks none", async () => {
      const { session } = await seed();
      const spray = { command: "nxc smb 192.0.2.20 -u zoe -p 'Winter2026!'", output: "SMB 192.0.2.20 445 FORGE [+] corp.lan\\zoe:Winter2026! (Pwn3d!)" };
      const [first, second] = await run(session.id, spray, spray);
      expect(first).toMatchObject({ outcome: "filed", lines: [0] });
      expect(second).toMatchObject({ outcome: "filed", lines: [] });
    });

    it("Undo of the first run, then the same scan again: its lines are marked again", async () => {
      const { eng, session } = await seed();
      const [first] = await run(session.id, { command: "nmap -p- $RHOST", output: NMAP });
      await undoCaptured(qc, eng.id, first!.outcome === "filed" ? first!.entryId : "");
      const [again] = await run(session.id, { command: "nmap -p- $RHOST", output: NMAP });
      expect(again).toMatchObject({ outcome: "filed", lines: [3, 4, 5] });
    });
  });

  it("files `export IP=… && nmap $IP` on the host the export names, not the session's (RAV-375)", async () => {
    const { eng, web, session } = await seed();
    await run(session.id, { command: "export IP=192.0.2.21 && nmap -p- $IP", output: "Starting Nmap 7.94" });
    const log = await fake.logList(eng.id);
    expect(log.map((e) => e.hostIds)).toEqual([[web.id]]);
  });

  it("skips cd, other housekeeping, empty lines and typos", async () => {
    const { eng, session } = await seed();
    const events = await run(
      session.id,
      { command: "cd loot" },
      { command: "clear" },
      { command: "" },
      { command: "nmpa -p- $RHOST", output: "zsh: command not found: nmpa", exitCode: 127 },
    );
    expect(events.map((e) => e.outcome === "skipped" && e.reason)).toEqual(["housekeeping", "housekeeping", "empty", "not-found"]);
    expect(await fake.logList(eng.id)).toEqual([]);
  });

  it("Undo removes the entry and what its output filed", async () => {
    const { eng, forge, session } = await seed();
    const [event] = await run(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    const entryId = event!.outcome === "filed" ? event!.entryId : "";
    await undoCaptured(qc, eng.id, entryId);
    expect(await fake.logList(eng.id)).toEqual([]);
    expect(await fake.servicesList(forge.id)).toEqual([]);
    expect(filedAs(useCaptureStore.getState().events, event!.commandId)).toBeNull();
  });

  it("Undo removes an entry whose output filed nothing", async () => {
    const { eng, session } = await seed();
    const [event] = await run(session.id, { command: "ls -la", output: "total 0" });
    await undoCaptured(qc, eng.id, event!.outcome === "filed" ? event!.entryId : "");
    expect(await fake.logList(eng.id)).toEqual([]);
  });

  it("is on by default, and turning it off stops filing until it is on again", async () => {
    const { eng, session } = await seed();
    expect((await fake.engagementGet(eng.id)).captureOn).toBe(true);
    await setCaptureOn(qc, eng.id, false);
    expect((await fake.engagementGet(eng.id)).captureOn).toBe(false);
    const [off] = await run(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    expect(off).toMatchObject({ outcome: "skipped", reason: "off" });
    expect(await fake.logList(eng.id)).toEqual([]);
    await setCaptureOn(qc, eng.id, true);
    await run(session.id, { command: "id", output: "uid=1000(kali)" });
    expect((await fake.logList(eng.id)).map((e) => e.title)).toHaveLength(1);
  });

  it("says in the entry when the output was cut short", async () => {
    const { eng, session } = await seed();
    await run(session.id, { command: "cat big.log", output: "the tail end", outputCutShort: true });
    expect((await fake.logList(eng.id))[0]!.observations).toBe(OUTPUT_CUT_SHORT);
  });

  it("marks no line of a scan whose output was cut short: its lines no longer start at the pane's first output row", async () => {
    const { session } = await seed();
    const [event] = await run(session.id, { command: "nmap -p- $RHOST", output: NMAP, outputCutShort: true });
    expect(event).toMatchObject({ outcome: "filed", lines: [] });
    expect(event!.outcome === "filed" && event!.summary?.counts.join(" ")).toMatch(/3 services/);
  });

  it("files each engagement's commands in their own engagement, oldest first", async () => {
    const { eng, session } = await seed();
    const other = await fake.engagementCreate({ name: "Other lab", kind: "lab" });
    const otherSession = await fake.terminalSpawn(other.id, null, 80, 24, () => {});
    fakeTerminal.finish(session.id, { command: "whoami", output: "kali" });
    fakeTerminal.finish(otherSession.id, { command: "id", output: "uid=1000(kali)" });
    fakeTerminal.finish(session.id, { command: "hostname", output: "kali" });
    await drainCaptured(qc);
    expect((await fake.logList(eng.id)).map((e) => e.content.kind === "command" && e.content.blocks[0]!.command).sort()).toEqual(["hostname", "whoami"]);
    expect((await fake.logList(other.id)).map((e) => e.content.kind === "command" && e.content.blocks[0]!.command)).toEqual(["id"]);
    expect(useCaptureStore.getState().events.map((e) => e.commandId)).toEqual([1, 2, 3]);
  });

  it("leaves commands waiting while the vault is locked, and files them once it opens", async () => {
    const { eng, session } = await seed();
    fakeTerminal.finish(session.id, { command: "id", output: "uid=1000(kali)" });
    vi.spyOn(fake, "terminalFinishedPending").mockRejectedValueOnce(new RavenError("locked", "The vault is locked"));
    await drainCaptured(qc);
    expect(await fake.logList(eng.id)).toEqual([]);
    expect(fakeTerminal.pending()).toHaveLength(1);
    await drainCaptured(qc);
    expect(await fake.logList(eng.id)).toHaveLength(1);
    expect(fakeTerminal.pending()).toEqual([]);
  });

  it("a lock between reading the queue and the save loses nothing: that command and the ones after it wait", async () => {
    const { eng, session } = await seed();
    fakeTerminal.finish(session.id, { command: "whoami", output: "kali" });
    fakeTerminal.finish(session.id, { command: "id", output: "uid=1000(kali)" });
    fakeTerminal.finish(session.id, { command: "hostname", output: "kali" });
    const create = fake.logCreate;
    let saves = 0;
    // The vault locks once the first command is filed: the second save is refused, as is the third.
    vi.spyOn(fake, "logCreate").mockImplementation(async (...args) => {
      if (++saves > 1) throw new RavenError("locked", "The vault is locked");
      return create(...args);
    });
    await drainCaptured(qc);
    expect((await fake.logList(eng.id)).map((e) => e.title)).toHaveLength(1);
    expect(fakeTerminal.pending().map((c) => c.command)).toEqual(["id", "hostname"]);
    expect(useCaptureStore.getState().events.map((e) => e.outcome)).toEqual(["filed"]);

    vi.mocked(fake.logCreate).mockRestore();
    await drainCaptured(qc);
    const commands = (await fake.logList(eng.id)).map((e) => e.content.kind === "command" && e.content.blocks[0]!.command);
    expect(commands.sort()).toEqual(["hostname", "id", "whoami"]);
    expect(fakeTerminal.pending()).toEqual([]);
  });

  it("acknowledges a command whose engagement is gone, so it can't hold up the rest", async () => {
    const { eng, session } = await seed();
    const gone = await fake.engagementCreate({ name: "Deleted lab", kind: "lab" });
    const goneSession = await fake.terminalSpawn(gone.id, null, 80, 24, () => {});
    fakeTerminal.finish(goneSession.id, { command: "id", output: "uid=1000(kali)" });
    fakeTerminal.finish(session.id, { command: "whoami", output: "kali" });
    await fake.engagementDelete(gone.id);
    await drainCaptured(qc);
    expect(useCaptureStore.getState().events.map((e) => e.outcome)).toEqual(["failed", "filed"]);
    expect(await fake.logList(eng.id)).toHaveLength(1);
    expect(fakeTerminal.pending()).toEqual([]);
  });

  it("files nothing twice when two finished commands wake it at once", async () => {
    const { eng, session } = await seed();
    fakeTerminal.finish(session.id, { command: "whoami", output: "kali" });
    fakeTerminal.finish(session.id, { command: "id", output: "uid=1000(kali)" });
    await Promise.all([drainCaptured(qc), drainCaptured(qc)]);
    expect(await fake.logList(eng.id)).toHaveLength(2);
  });

  it("files a command once when a reload falls between its save and the ack", async () => {
    const { eng, forge, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    // The entry and what its output proved are saved; then the webview reloads before Rust hears it was filed.
    vi.spyOn(fake, "terminalFinishedAck").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(fakeTerminal.pending().map((c) => c.id)).toEqual([id]);
    useCaptureStore.getState().reset(); // a reload starts the webview's stores again

    const create = vi.spyOn(fake, "logCreate");
    const file = vi.spyOn(fake, "extractionFile");
    const engagement = vi.spyOn(fake, "engagementGet");
    await drainCaptured(qc);
    expect(create).not.toHaveBeenCalled();
    // Its interpreters finished: nothing runs again.
    expect(file).not.toHaveBeenCalled();
    expect(engagement).not.toHaveBeenCalled();
    expect((await fake.logList(eng.id)).map((e) => e.id)).toEqual([entry!.id]);
    expect((await fake.servicesList(forge.id)).map((s) => s.port).sort((a, b) => a - b)).toEqual([22, 80, 445]);
    expect(fakeTerminal.pending()).toEqual([]);
    const [event] = useCaptureStore.getState().events;
    expect(event).toMatchObject({ commandId: id, outcome: "filed", entryId: entry!.id, hostIds: [forge.id], error: null });
    expect(event!.outcome === "filed" && event!.summary?.counts.join(" ")).toMatch(/3 services/);
  });

  it("finishes the interpreters when a reload falls between saving the entry and filing what it proves", async () => {
    const { eng, forge, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    // The entry is saved; the webview reloads before the store files what its output proves. The failed filing keeps
    // the command unacknowledged, as the reload would.
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(await fake.servicesList(forge.id)).toEqual([]);
    expect(await fake.extractionGet(entry!.id)).toBeNull();
    expect(fakeTerminal.pending().map((c) => c.id)).toEqual([id]);
    useCaptureStore.getState().reset();

    const create = vi.spyOn(fake, "logCreate");
    const file = vi.spyOn(fake, "extractionFile");
    file.mockClear(); // the same spy as the interrupted save's
    await drainCaptured(qc);
    expect(create).not.toHaveBeenCalled();
    expect(file).toHaveBeenCalledTimes(1);
    expect(file).toHaveBeenCalledWith(eng.id, entry!.id, expect.anything());
    expect((await fake.logList(eng.id)).map((e) => e.id)).toEqual([entry!.id]);
    expect((await fake.servicesList(forge.id)).map((s) => s.port).sort((a, b) => a - b)).toEqual([22, 80, 445]);
    expect(fakeTerminal.pending()).toEqual([]);
    const [event] = useCaptureStore.getState().events;
    expect(event).toMatchObject({ commandId: id, outcome: "filed", entryId: entry!.id, hostIds: [forge.id], error: null });
    expect(event!.outcome === "filed" && event!.summary?.counts.join(" ")).toMatch(/3 services/);
    // Undo still takes back what the finished run filed.
    await undoCaptured(qc, eng.id, entry!.id);
    expect(await fake.servicesList(forge.id)).toEqual([]);
  });

  it("finishes the interpreters even if Capture was turned off after the entry was saved", async () => {
    const { eng, forge, session } = await seed();
    fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    await setCaptureOn(qc, eng.id, false);
    await drainCaptured(qc);
    expect((await fake.servicesList(forge.id)).map((s) => s.port).sort((a, b) => a - b)).toEqual([22, 80, 445]);
    expect(fakeTerminal.pending()).toEqual([]);
  });

  it("files what a new host's scan proves when the reload came after the save made the host", async () => {
    const { eng, session } = await seed();
    const scan = NMAP.replace("192.0.2.20", "192.0.2.30");
    fakeTerminal.finish(session.id, { command: "nmap -p- 192.0.2.30", output: scan });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    const made = (await fake.hostsList(eng.id)).find((h) => h.ip === "192.0.2.30")!;
    expect(await fake.servicesList(made.id)).toEqual([]);
    await drainCaptured(qc);
    expect((await fake.servicesList(made.id)).map((s) => s.port).sort((a, b) => a - b)).toEqual([22, 80, 445]);
    expect((await fake.hostsList(eng.id)).filter((h) => h.ip === "192.0.2.30")).toHaveLength(1);
  });

  it("Undo after the drain finished the interpreters removes the host the interrupted save made (RAV-153)", async () => {
    const { eng, forge, web, session } = await seed();
    const scan = NMAP.replace("192.0.2.20", "192.0.2.30");
    fakeTerminal.finish(session.id, { command: "nmap -p- 192.0.2.30", output: scan });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    const made = (await fake.hostsList(eng.id)).find((h) => h.ip === "192.0.2.30")!;
    const [entry] = await fake.logList(eng.id);
    // The entry keeps the host its save made, written with it.
    expect(entry!.createdHostIds).toEqual([made.id]);
    useCaptureStore.getState().reset(); // a reload starts the webview's stores again
    const file = vi.spyOn(fake, "extractionFile");
    file.mockClear();
    await drainCaptured(qc);
    expect(file.mock.calls[0]![2].createdHostIds).toEqual([made.id]);
    expect((await fake.extractionGet(entry!.id))!.record.createdHostIds).toEqual([made.id]);
    await undoCaptured(qc, eng.id, entry!.id);
    expect(await fake.logList(eng.id)).toEqual([]);
    // As Undo of a save that ran straight through: the host it made goes, the hosts that were there stay.
    expect((await fake.hostsList(eng.id)).map((h) => h.id).sort()).toEqual([forge.id, web.id].sort());
  });

  it("Undo of a save that ran straight through still removes the host it made", async () => {
    const { eng, forge, web, session } = await seed();
    const [event] = await run(session.id, { command: "nmap -p- 192.0.2.30", output: NMAP.replace("192.0.2.20", "192.0.2.30") });
    expect((await fake.hostsList(eng.id)).some((h) => h.ip === "192.0.2.30")).toBe(true);
    await undoCaptured(qc, eng.id, event!.outcome === "filed" ? event!.entryId : "");
    expect((await fake.hostsList(eng.id)).map((h) => h.id).sort()).toEqual([forge.id, web.id].sort());
  });

  it("Undo after the drain leaves a host that existed before the capture", async () => {
    const { eng, forge, web, session } = await seed();
    fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(entry!.createdHostIds).toBeUndefined();
    await drainCaptured(qc);
    expect((await fake.extractionGet(entry!.id))!.record.createdHostIds).toEqual([]);
    await undoCaptured(qc, eng.id, entry!.id);
    expect(await fake.servicesList(forge.id)).toEqual([]);
    expect((await fake.hostsList(eng.id)).map((h) => h.id).sort()).toEqual([forge.id, web.id].sort());
  });

  it("the drain leaves out a host the interrupted save made that was deleted since", async () => {
    const { eng, session } = await seed();
    const scan = NMAP.replace("192.0.2.20", "192.0.2.30");
    fakeTerminal.finish(session.id, { command: "nmap -p- 192.0.2.30", output: scan });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    const made = (await fake.hostsList(eng.id)).find((h) => h.ip === "192.0.2.30")!;
    const [entry] = await fake.logList(eng.id);
    await fake.hostDelete(made.id);
    await drainCaptured(qc);
    expect(fakeTerminal.pending()).toEqual([]);
    expect((await fake.extractionGet(entry!.id))?.record.createdHostIds ?? []).not.toContain(made.id);
  });

  it("doesn't rerun interpreters that found nothing when a reload falls before the ack", async () => {
    const { eng, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "ls -la", output: "total 0" });
    vi.spyOn(fake, "terminalFinishedAck").mockRejectedValueOnce(new RavenError("io", "the webview went away"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(await fake.extractionGet(entry!.id)).toBeNull();
    expect(await fake.logInterpreted(entry!.id)).toBe(true);
    useCaptureStore.getState().reset();

    // Rerunning them would read the engagement and its hosts again.
    const engagement = vi.spyOn(fake, "engagementGet");
    const file = vi.spyOn(fake, "extractionFile");
    const mark = vi.spyOn(fake, "logSetInterpreted");
    await drainCaptured(qc);
    expect(engagement).not.toHaveBeenCalled();
    expect(file).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    expect(fakeTerminal.pending()).toEqual([]);
    expect(useCaptureStore.getState().events).toEqual([expect.objectContaining({ commandId: id, outcome: "filed", entryId: entry!.id, summary: null, error: null })]);
  });

  it("a failed save keeps the command, and it is filed once later", async () => {
    const { eng, session } = await seed();
    fakeTerminal.finish(session.id, { command: "id", output: "uid=1000(kali)" });
    vi.spyOn(fake, "logCreate").mockRejectedValueOnce(new RavenError("io", "disk full"));
    await drainCaptured(qc);
    expect(await fake.logList(eng.id)).toEqual([]);
    expect(fakeTerminal.pending()).toHaveLength(1);
    await drainCaptured(qc);
    await drainCaptured(qc);
    expect(await fake.logList(eng.id)).toHaveLength(1);
    expect(fakeTerminal.pending()).toEqual([]);
  });

  // RAV-155: the entry is saved, then the store can't file what its output proves.
  it.each(["locked", "io"] as const)("keeps a command whose saved entry's filing failed with `%s`, and records nothing", async (code) => {
    const { eng, forge, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    const ack = vi.spyOn(fake, "terminalFinishedAck");
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError(code, "can't file"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(entry).toBeDefined();
    expect(await fake.logInterpreted(entry!.id)).toBe(false);
    expect(await fake.servicesList(forge.id)).toEqual([]);
    expect(ack).not.toHaveBeenCalled();
    expect(fakeTerminal.pending().map((c) => c.id)).toEqual([id]);
    expect(useCaptureStore.getState().events).toEqual([]);
  });

  it("files a kept command's proof on the next drain, on the entry already saved, and acknowledges it then", async () => {
    const { eng, forge, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("locked", "The vault is locked"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);

    // The unlock drains again.
    const create = vi.spyOn(fake, "logCreate");
    await drainCaptured(qc);
    expect(create).not.toHaveBeenCalled();
    expect((await fake.logList(eng.id)).map((e) => e.id)).toEqual([entry!.id]);
    expect(await fake.logInterpreted(entry!.id)).toBe(true);
    expect((await fake.servicesList(forge.id)).map((s) => s.port).sort((a, b) => a - b)).toEqual([22, 80, 445]);
    expect(fakeTerminal.pending()).toEqual([]);
    const [event] = useCaptureStore.getState().events;
    expect(event).toMatchObject({ commandId: id, outcome: "filed", entryId: entry!.id, hostIds: [forge.id], error: null });
    expect(event!.outcome === "filed" && event!.summary?.counts.join(" ")).toMatch(/3 services/);
  });

  it("keeps the commands after a kept one waiting, in order", async () => {
    const { eng, session } = await seed();
    fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    fakeTerminal.finish(session.id, { command: "id", output: "uid=1000(kali)" });
    fakeTerminal.finish(session.id, { command: "hostname", output: "kali" });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("locked", "The vault is locked"));
    await drainCaptured(qc);
    expect(fakeTerminal.pending().map((c) => c.command)).toEqual(["nmap -p- $RHOST", "id", "hostname"]);
    expect(await fake.logList(eng.id)).toHaveLength(1);
    expect(useCaptureStore.getState().events).toEqual([]);

    await drainCaptured(qc);
    expect(fakeTerminal.pending()).toEqual([]);
    expect(await fake.logList(eng.id)).toHaveLength(3);
    expect(useCaptureStore.getState().events.map((e) => e.outcome)).toEqual(["filed", "filed", "filed"]);
  });

  it("acknowledges a command whose interpreters threw (not the store), so the queue doesn't stall behind it", async () => {
    const { eng, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    fakeTerminal.finish(session.id, { command: "id", output: "uid=1000(kali)" });
    vi.mocked(interpretEntry).mockImplementationOnce(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'port')");
    });
    await drainCaptured(qc);
    const log = await fake.logList(eng.id);
    expect(log).toHaveLength(2);
    expect(fakeTerminal.pending()).toEqual([]);
    expect(useCaptureStore.getState().events.map((e) => e.outcome)).toEqual(["filed", "filed"]);
    expect(useCaptureStore.getState().events[0]).toMatchObject({ commandId: id, outcome: "filed", error: EXTRACTION_FAILED });
  });

  it("acknowledges a saved entry whose filing failed for good, with the error", async () => {
    const { eng, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    vi.spyOn(fake, "extractionFile").mockRejectedValueOnce(new RavenError("validation", "refused"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(fakeTerminal.pending()).toEqual([]);
    expect(useCaptureStore.getState().events).toEqual([
      expect.objectContaining({ commandId: id, outcome: "filed", entryId: entry!.id, error: EXTRACTION_FAILED }),
    ]);
  });

  it("acknowledges a command whose proof was filed when a step after it fails, with the error", async () => {
    const { eng, forge, session } = await seed();
    const id = fakeTerminal.finish(session.id, { command: "nmap -p- $RHOST", output: NMAP });
    vi.spyOn(fake, "extractionFinish").mockRejectedValueOnce(new RavenError("locked", "The vault is locked"));
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(await fake.logInterpreted(entry!.id)).toBe(true);
    expect((await fake.servicesList(forge.id)).map((s) => s.port).sort((a, b) => a - b)).toEqual([22, 80, 445]);
    expect(fakeTerminal.pending()).toEqual([]);
    expect(useCaptureStore.getState().events).toEqual([
      expect.objectContaining({ commandId: id, outcome: "filed", entryId: entry!.id, error: EXTRACTION_FAILED }),
    ]);
  });

  it("after Undo, a new run of the same command is filed again", async () => {
    const { eng, session } = await seed();
    const [first] = await run(session.id, { command: "id", output: "uid=1000(kali)" });
    await undoCaptured(qc, eng.id, first!.outcome === "filed" ? first!.entryId : "");
    expect(await fake.logList(eng.id)).toEqual([]);
    const [second] = await run(session.id, { command: "id", output: "uid=1000(kali)" });
    const log = await fake.logList(eng.id);
    expect(log).toHaveLength(1);
    expect(second).toMatchObject({ outcome: "filed", entryId: log[0]!.id });
  });

  it("tells command 1 of one app run from command 1 of the next", async () => {
    const { eng, session } = await seed();
    await run(session.id, { command: "whoami", output: "kali" });
    // Rust restarts: its numbers start again, under a new run id. The Log keeps what the last run filed.
    fakeTerminal.reset();
    const again = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const [event] = await run(again.id, { command: "hostname", output: "kali" });
    expect(event).toMatchObject({ commandId: 1, outcome: "filed" });
    expect((await fake.logList(eng.id)).map((e) => e.content.kind === "command" && e.content.blocks[0]!.command).sort()).toEqual(["hostname", "whoami"]);
  });

  it("a session pinned to no host files $RHOST at engagement level", async () => {
    const { eng } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    await run(loose.id, { command: "nmap -p- $RHOST", output: "" });
    expect((await fake.logList(eng.id)).map((e) => e.hostIds)).toEqual([[]]);
  });
});

// A caught shell's commands, as Rust splits them from the outer command's output by prompt (RAV-85): no exit code,
// each with the caught shell's prompt, and the outer command, filed last, with only what came before the first prompt.
describe("Capture in a caught shell", () => {
  const PROOF = "0123456789abcdef0123456789abcdef";
  const caught = (command: string, output: string, prompt = "www-data@forge:/var/www$", caughtShell: CaughtShell | null = null): FakeFinished => ({
    prompt,
    command,
    output,
    exitCode: null,
    caughtShell,
  });

  it("files id, sudo -l and cat proof.txt on the host the prompt names, the last as its flag, and skips exit", async () => {
    const { eng, forge } = await seed();
    // A session pinned to no host: the prompt alone says where they ran.
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const events = await run(
      loose.id,
      caught("id", "uid=33(www-data) gid=33(www-data) groups=33(www-data)"),
      caught("sudo -l", "User www-data may run the following commands on forge:\n    (root) NOPASSWD: /usr/bin/find"),
      caught("cat /root/proof.txt", PROOF),
      caught("exit", "exit"),
      { command: "nc -lvnp 4444", output: "listening on [any] 4444 ...\nconnect to [192.0.2.200] from (UNKNOWN) [192.0.2.20] 50812", exitCode: 0 },
    );
    expect(events.map((e) => e.outcome === "skipped" ? e.reason : e.outcome)).toEqual(["filed", "filed", "filed", "housekeeping", "filed"]);
    const log = await fake.logList(eng.id);
    const byKind = (kind: string) => log.filter((e) => e.kind === kind);
    const onForge = log.filter((e) => e.hostIds.includes(forge.id));
    expect(onForge.map((e) => e.kind).sort()).toEqual(["command", "command", "flag"]);
    expect(onForge.every((e) => e.hostIds.length === 1 && e.ranOn === "forge")).toBe(true);
    expect(byKind("flag")[0]!.content).toEqual({
      kind: "flag",
      flagKind: "proof",
      value: PROOF,
      attachmentId: "",
      proof: `cat /root/proof.txt\n${PROOF}`,
    });
    // The listener itself names no host, and keeps only its own output.
    const nc = log.find((e) => e.content.kind === "command" && e.content.blocks[0]!.command === "nc -lvnp 4444")!;
    expect(nc.hostIds).toEqual([]);
    expect(nc.content.kind === "command" && nc.content.blocks[0]!.output).not.toContain("uid=");
  });

  it("privesc vectors: a second sudo -l with the same rules marks none (RAV-336)", async () => {
    const { eng } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const sudo = caught("sudo -l", sudoL);
    const [first, second] = await run(loose.id, sudo, sudo);
    expect(first!.outcome === "filed" && first!.lines.length).toBeGreaterThan(0);
    expect(second).toMatchObject({ outcome: "filed", lines: [] });
  });

  it("an identity's vector new to the store marks the identity's line, though the identity is unchanged (RAV-336)", async () => {
    const { eng, forge } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const id = caught("id", "uid=33(www-data) gid=33(www-data) groups=33(www-data),999(docker)");
    const [first] = await run(loose.id, id);
    expect(first).toMatchObject({ outcome: "filed", lines: [0] });
    // The user deleted the vector: the same id again files it again, and the notice and the mark agree.
    for (const v of await fake.vectorsList(forge.id)) await fake.vectorDelete(v.id);
    const [second, third] = await run(loose.id, id, id);
    expect(second).toMatchObject({ outcome: "filed", lines: [0] });
    expect(second!.outcome === "filed" && second!.summary?.wins).toEqual(["docker group on forge"]);
    expect(third).toMatchObject({ outcome: "filed", lines: [] });
  });

  it("skips a typo whose whole output is its shell's \"command not found\", and files one that printed more (RAV-159)", async () => {
    const { eng } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const events = await run(
      loose.id,
      caught("nmpa -p- 192.0.2.20", "bash: nmpa: command not found"),
      caught("nmpa; id", "bash: nmpa: command not found\nuid=33(www-data) gid=33(www-data) groups=33(www-data)"),
      caught("grep foo notes.txt", "foo not found"),
    );
    expect(events.map((e) => e.outcome === "skipped" ? e.reason : e.outcome)).toEqual(["not-found", "filed", "filed"]);
    const log = await fake.logList(eng.id);
    expect(log.map((e) => e.content.kind === "command" && e.content.blocks[0]!.command).sort()).toEqual(["grep foo notes.txt", "nmpa; id"]);
  });

  it("files a PowerShell shell's commands on the host the outer command names, since its prompt names none", async () => {
    const { eng, forge, web } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const winrm = { promptHost: null, outerCommand: "evil-winrm -i 192.0.2.20 -u carol -p 'Passw0rd!'", peer: null };
    await run(
      loose.id,
      caught("whoami", "ms01\\carol", "*Evil-WinRM* PS C:\\Users\\carol\\Documents>", winrm),
      caught("Test-NetConnection 192.0.2.21 -Port 445", "TcpTestSucceeded : True", "*Evil-WinRM* PS C:\\Users\\carol\\Documents>", winrm),
    );
    const log = await fake.logList(eng.id);
    // A line that names another host still files on it (terminal spec §7).
    expect(log.map((e) => [e.content.kind === "command" && e.content.blocks[0]!.command, e.hostIds]).sort()).toEqual([
      ["Test-NetConnection 192.0.2.21 -Port 445", [web.id]],
      ["whoami", [forge.id]],
    ]);
  });

  it("files a PowerShell shell's commands at engagement level when no host resolves for the shell", async () => {
    const { eng } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    await run(loose.id, caught("id", "", "PS C:\\>", { promptHost: null, outerCommand: "nc -lvnp 4444", peer: "198.51.100.9" }));
    const log = await fake.logList(eng.id);
    expect(log.map((e) => e.hostIds)).toEqual([[]]);
  });

  it("files a Red Hat shell's commands on the host its `[user@host path]$` prompt names", async () => {
    const { eng, forge } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const prompt = "[apache@forge html]$";
    await run(
      loose.id,
      caught("id", "uid=48(apache) gid=48(apache) groups=48(apache)", prompt),
      caught("sudo -l", "User apache may run the following commands on forge:\n    (root) NOPASSWD: /usr/bin/vim", prompt),
    );
    const log = await fake.logList(eng.id);
    expect(log.map((e) => [e.content.kind === "command" && e.content.blocks[0]!.command, e.hostIds, e.ranOn]).sort()).toEqual([
      ["id", [forge.id], "forge"],
      ["sudo -l", [forge.id], "forge"],
    ]);
  });

  it("files a `bash-5.1$` shell's commands on the address a listener caught it from, unless the line names a host", async () => {
    const { eng, forge, web } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const listener = { promptHost: null, outerCommand: "nc -lvnp 4444", peer: "192.0.2.21" };
    await run(
      loose.id,
      caught("id", "uid=995(svc) gid=995(svc) groups=995(svc)", "bash-5.1$", listener),
      caught("curl http://192.0.2.20/", "<html>", "bash-5.1$", listener),
    );
    const log = await fake.logList(eng.id);
    expect(log.map((e) => [e.content.kind === "command" && e.content.blocks[0]!.command, e.hostIds]).sort()).toEqual([
      ["curl http://192.0.2.20/", [forge.id]],
      ["id", [web.id]],
    ]);
  });

  it("files a root `bash-5.1#` shell's commands on the host the last host-naming prompt named (`sudo -i` on forge)", async () => {
    const { eng, forge } = await seed();
    const loose = await fake.terminalSpawn(eng.id, null, 80, 24, () => {});
    const shell = { outerCommand: "nc -lvnp 4444", peer: "192.0.2.21" };
    await run(
      loose.id,
      caught("sudo -i", "", "www-data@forge:~$", { ...shell, promptHost: "www-data@forge" }),
      caught("id", "uid=0(root) gid=0(root) groups=0(root)", "bash-5.1#", { ...shell, promptHost: "www-data@forge" }),
    );
    const log = await fake.logList(eng.id);
    expect(log.map((e) => [e.content.kind === "command" && e.content.blocks[0]!.command, e.hostIds]).sort()).toEqual([
      ["id", [forge.id]],
      ["sudo -i", [forge.id]],
    ]);
  });
});

// Variables a shell set on an earlier typed line (terminal spec §7, RAV-377): remembered in memory while their value
// names a target, per shell, and expanded before the line's hosts are read. The Log keeps the line as typed.
describe("Capture with a session's variables", () => {
  const bash = (command: string, outerCommand: string): FakeFinished => ({
    prompt: "bash-5.1$",
    command,
    output: "",
    exitCode: null,
    caughtShell: { promptHost: null, outerCommand, peer: null },
  });
  const hostsOf = async (engagementId: string) => (await fake.logList(engagementId)).map((e) => e.hostIds);

  it("files `nmap -p- $IP` on the host an earlier `export IP=…` named, and keeps the line as typed", async () => {
    const { eng, web, session } = await seed();
    const [exported] = await run(session.id, { command: "export IP=192.0.2.21" });
    expect(exported).toMatchObject({ outcome: "skipped", reason: "housekeeping" });
    await run(session.id, { command: "nmap -p- $IP", output: "Starting Nmap 7.94" }, { command: "gobuster dir -u http://${IP}/" });
    const log = await fake.logList(eng.id);
    expect(log.map((e) => e.hostIds)).toEqual([[web.id], [web.id]]);
    expect(log.map((e) => (e.content.kind === "command" ? e.content.blocks[0]!.command : null)).sort()).toEqual([
      "gobuster dir -u http://${IP}/",
      "nmap -p- $IP",
    ]);
  });

  it("skips a bare `IP=…` line as noise, and still files a later `nmap $IP` on the host it named (RAV-379)", async () => {
    const { eng, web, session } = await seed();
    const [assigned] = await run(session.id, { command: "IP=192.0.2.21", exitCode: 0 });
    expect(assigned).toMatchObject({ outcome: "skipped", reason: "housekeeping" });
    await run(session.id, { command: "nmap -p- $IP", output: "Starting Nmap 7.94" });
    expect(await hostsOf(eng.id)).toEqual([[web.id]]);
  });

  it("keeps a host's name, from a plain assignment in a chained line", async () => {
    const { eng, web, session } = await seed();
    await run(session.id, { command: "cd loot; T=web02", exitCode: 0 }, { command: "nxc smb $T" });
    expect(await hostsOf(eng.id)).toContainEqual([web.id]);
  });

  it("forgets one `unset` clears, and a reassignment replaces the value", async () => {
    const { eng, forge, session } = await seed();
    const nmapHosts = async () =>
      (await fake.logList(eng.id))
        .filter((e) => e.content.kind === "command" && e.content.blocks[0]!.command.startsWith("nmap"))
        .sort((a, b) => a.at - b.at)
        .map((e) => e.hostIds);
    await run(session.id, { command: "export IP=192.0.2.21" }, { command: "export IP=192.0.2.20" }, { command: "nmap $IP" });
    expect(await nmapHosts()).toEqual([[forge.id]]);
    await run(session.id, { command: "unset IP" }, { command: "nmap -sV $IP" });
    expect(await nmapHosts()).toEqual([[forge.id], []]);
    // A value that names no target replaces the old one too, so `$IP` no longer names the old host.
    await run(session.id, { command: "export IP=192.0.2.21" }, { command: "export IP=$(cat target.txt)" }, { command: "nmap -sC $IP" });
    expect(await nmapHosts()).toEqual([[forge.id], [], []]);
  });

  it("never keeps a value that isn't an IP, a CIDR or a known host, and writes none to the vault", async () => {
    const { eng, session } = await seed();
    await run(session.id, { command: "export PASS=Winter2024!" }, { command: "export NET=192.0.2.0/24" }, { command: "nxc smb $NET -p $PASS" });
    const log = await fake.logList(eng.id);
    expect(log).toHaveLength(1);
    expect(log[0]!.content).toMatchObject({ kind: "command", blocks: [{ command: "nxc smb $NET -p $PASS" }] });
    // A CIDR names no host, so the sweep stays engagement-level, as `nxc smb 192.0.2.0/24` does.
    expect(log[0]!.hostIds).toEqual([]);
    expect(JSON.stringify(await fake.logList(eng.id))).not.toContain("Winter2024!");
  });

  it("doesn't expand Raven's own shell's variables in a caught shell, and does again once it ends", async () => {
    const { eng, forge, web, session } = await seed();
    await run(session.id, { command: "export IP=192.0.2.21" });
    // In the ssh on forge, `$IP` is unset: the command goes to the caught shell's host, not web02.
    await run(session.id, bash("nmap $IP", "ssh bob@192.0.2.20"));
    expect(await hostsOf(eng.id)).toEqual([[forge.id]]);
    // A variable set in the caught shell stays there.
    await run(session.id, bash("export T=192.0.2.21", "ssh bob@192.0.2.20"), { command: "ssh bob@192.0.2.20" }, { command: "nxc smb $T" });
    // Back in Raven's own shell, `$IP` names web02 again.
    await run(session.id, { command: "nmap $IP" });
    const log = await fake.logList(eng.id);
    const typed = (e: (typeof log)[number]) => (e.content.kind === "command" ? e.content.blocks[0]!.command : "");
    expect(log.filter((e) => typed(e) === "nxc smb $T").map((e) => e.hostIds)).toEqual([[]]);
    expect(log.filter((e) => typed(e) === "nmap $IP").map((e) => e.hostIds).sort()).toEqual([[forge.id], [web.id]].sort());
  });

  it("a caught shell's variables go when it ends: the next ssh starts with none", async () => {
    const { eng, forge, session } = await seed();
    await run(session.id, bash("export T=192.0.2.21", "ssh bob@192.0.2.20"), { command: "ssh bob@192.0.2.20" });
    await run(session.id, bash("nmap $T", "ssh bob@192.0.2.20"));
    expect((await hostsOf(eng.id)).at(-1)).toEqual([forge.id]);
  });

  it("finds a caught shell's host from an outer `ssh bob@$IP`", async () => {
    const { eng, web, session } = await seed();
    await run(session.id, { command: "export IP=192.0.2.21" }, bash("whoami", "ssh bob@$IP"));
    expect(await hostsOf(eng.id)).toEqual([[web.id]]);
  });

  it("a repeated ssh hop inside a caught shell starts with none of the last hop's variables", async () => {
    const { session } = await seed();
    const shell = (promptHost: string) => ({ promptHost, outerCommand: "ssh bob@192.0.2.20", peer: null });
    const hop = (command: string, promptHost: string): FakeFinished => ({
      prompt: `${promptHost}:~$`,
      command,
      output: "",
      exitCode: null,
      caughtShell: shell(promptHost),
    });
    const ipIn = async (promptHost: string) => (await variablesFor({ sessionId: session.id, caughtShell: shell(promptHost) })).variables.get("IP");
    await run(session.id, hop("export IP=192.0.2.21", "root@web02"));
    expect(await ipIn("root@web02")).toBe("192.0.2.21");
    // `exit` back to forge, then `ssh root@web02` again: a new login, which inherits nothing.
    await run(session.id, hop("exit", "bob@forge"), hop("ssh root@web02", "bob@forge"));
    expect(await ipIn("root@web02")).toBeUndefined();
    await run(session.id, hop("id", "root@web02"));
    expect(await ipIn("root@web02")).toBeUndefined();
  });

  it("keeps an assignment behind && only when the line's exit code shows it ran", async () => {
    const { eng, web, session } = await seed();
    const nmapHosts = async () =>
      (await fake.logList(eng.id)).filter((e) => e.content.kind === "command" && e.content.blocks[0]!.command.startsWith("nmap")).map((e) => e.hostIds);
    await run(session.id, { command: "ping -c1 192.0.2.21 && export IP=192.0.2.21", exitCode: 1 }, { command: "nmap $IP" });
    expect(await nmapHosts()).toEqual([[]]);
    await run(session.id, { command: "ping -c1 192.0.2.21 && export IP=192.0.2.21", exitCode: 0 }, { command: "nmap -sV $IP" });
    expect((await nmapHosts()).sort()).toEqual([[], [web.id]]);
    // nmap failing after the export ran: IP may be the new value, so the old one isn't kept.
    await run(session.id, { command: "cd loot && export IP=192.0.2.22 && nmap -p- $IP", exitCode: 1 });
    expect((await variablesFor({ sessionId: session.id, caughtShell: null })).variables.has("IP")).toBe(false);
  });

  it("keeps a session's variables through a webview reload, in Rust with the session, never in the Log", async () => {
    const { eng, web, session } = await seed();
    await run(session.id, { command: "export IP=192.0.2.21" });
    // A reload empties the webview's memory; the session, and what Rust keeps with it, lives on.
    resetSessionVariables();
    await run(session.id, { command: "nmap $IP" });
    expect(await hostsOf(eng.id)).toEqual([[web.id]]);
  });

  it("forgets a session's variables when its shell exits: Rust drops them with the session", async () => {
    const { session } = await seed();
    await run(session.id, { command: "export IP=192.0.2.21" });
    expect((await variablesFor({ sessionId: session.id, caughtShell: null })).variables.get("IP")).toBe("192.0.2.21");
    fakeTerminal.exit(session.id, 0);
    await sessionEnded(session.id);
    expect((await variablesFor({ sessionId: session.id, caughtShell: null })).variables.size).toBe(0);
  });
});
