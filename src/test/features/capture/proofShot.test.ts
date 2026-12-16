// Proof (design spec §2.3, RAV-222): with Session Capture on, a flag a finished command prints is saved with a
// screenshot of its pane, taken right then, and the pane's text is checked for the Target host's IP. Through the
// store, as terminalCapture.test.ts files commands: the fake terminal queues them, and a stand-in pane is drawn.
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeTerminal, type FakeFinished } from "../../../audit/fakeTerminal";
import {
  drainCaptured,
  forgetFlagShots,
  setCaptureOn,
  shootFinished,
  undoCaptured,
  type FiledProof,
} from "../../../features/capture/terminalCapture";
import { useCaptureStore, type CaptureEvent } from "../../../features/capture/useCaptureStore";
import { registerPane } from "../../../features/terminal/paneShots";
import { retakeProof } from "../../../features/terminal/useProofNotice";
import { useNotificationStore } from "../../../features/workspace/useNotificationStore";
import { useTargetStore } from "../../../features/workspace/useTargetStore";
import { fake, resetFake } from "../../support/fakeStore";

vi.mock("../../../lib/api", () => import("../../../audit/fakeApi"));
// jsdom draws no canvas: an off-screen shot's picture says which rows it was drawn from instead.
vi.mock("../../../features/terminal/paneImage", async (original) => ({
  ...(await original<typeof import("../../../features/terminal/paneImage")>()),
  bufferImage: vi.fn(async (_buffer: unknown, top: number) => new Blob([`offscreen-from-${top}`], { type: "image/png" })),
}));

const PROOF = "0123456789abcdef0123456789abcdef";
/** Read in a root shell on forge, whose prompt says where it ran. */
const onForge = (command: string) => ({ prompt: "root@forge:~# ", command, output: PROOF, exitCode: null });
const CAT_PROOF = onForge("cat /root/proof.txt");

let qc: QueryClient;
let unregister: (() => void) | null = null;
let unlisten: () => void = () => {};

beforeEach(() => {
  resetFake();
  forgetFlagShots();
  // As useTerminalCapture: each finished command is offered for its shot as it finishes.
  unlisten = fakeTerminal.onFinished(shootFinished);
  qc = new QueryClient();
  useCaptureStore.getState().reset();
  useNotificationStore.getState().reset();
  useTargetStore.getState().reset();
});

afterEach(() => {
  unlisten();
  unregister?.();
  unregister = null;
});

/** forge (192.0.2.20), the Target, with a session pinned to it. */
async function seed() {
  const eng = await fake.engagementCreate({ name: "Forge lab", kind: "lab", scopeCidrs: ["192.0.2.0/24"] });
  const forge = await fake.hostCreate(eng.id, { name: "forge", ip: "192.0.2.20" });
  const session = await fake.terminalSpawn(eng.id, forge.id, 80, 24, () => {});
  useTargetStore.getState().pick(eng.id, forge.id);
  return { eng, forge, session };
}

/** A pane drawing `sessionId` that shows `text` (`shows` changes it), its picture the bytes of `picture`. Counts its shots. */
function drawPane(sessionId: string, text: string, picture = "shot-1") {
  const pane = { text, picture };
  const shoot = vi.fn(async () => ({ png: new Blob([pane.picture], { type: "image/png" }), text: pane.text }));
  unregister = registerPane(sessionId, { shoot });
  return Object.assign(shoot, { shows: (next: string, picture: string) => Object.assign(pane, { text: next, picture }) });
}

async function run(sessionId: string, command: FakeFinished): Promise<CaptureEvent> {
  const id = fakeTerminal.finish(sessionId, command);
  await drainCaptured(qc);
  return useCaptureStore.getState().events.find((e) => e.commandId === id)!;
}

const proofOf = (event: CaptureEvent): FiledProof | undefined => (event.outcome === "filed" ? event.proof : undefined);

async function attachmentText(attachmentId: string): Promise<string> {
  return atob((await fake.attachmentGet(attachmentId)).dataBase64);
}

describe("Proof", () => {
  it("saves one flag entry with its pane's screenshot, and its notice says the shot shows the IP", async () => {
    const { eng, forge, session } = await seed();
    const shoot = drawPane(session.id, `kali@kali$ cat /root/proof.txt\n${PROOF}\ninet 192.0.2.20/24 brd 192.0.2.255`);
    const event = await run(session.id, CAT_PROOF);

    const log = await fake.logList(eng.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: "flag", hostIds: [forge.id] });
    const content = log[0]!.content;
    expect(content).toMatchObject({ kind: "flag", flagKind: "proof", value: PROOF, proof: `cat /root/proof.txt\n${PROOF}` });
    expect(content.kind === "flag" && content.attachmentId).toBeTruthy();
    expect(await attachmentText(content.kind === "flag" ? content.attachmentId! : "")).toBe("shot-1");
    expect(shoot).toHaveBeenCalledTimes(1);

    expect(proofOf(event)).toEqual({ flagKind: "proof", ip: "192.0.2.20", missing: null, windows: false, noShot: false });
    expect(useNotificationStore.getState().notices.map((n) => n.kind)).toEqual(["proof"]);
    expect(useNotificationStore.getState().notices[0]).toMatchObject({ kind: "proof", missing: null, noShot: false });
  });

  it("still saves the flag when the shot doesn't show the IP, and its notice says which IP is missing", async () => {
    const { eng, session } = await seed();
    // 192.0.2.2 is not 192.0.2.20: an address that only starts the same doesn't count.
    drawPane(session.id, `kali@kali$ cat /root/proof.txt\n${PROOF}\ninet 192.0.2.2/24`);
    const event = await run(session.id, onForge("cat local.txt"));

    const log = await fake.logList(eng.id);
    expect(log.map((e) => e.content.kind === "flag" && e.content.flagKind)).toEqual(["local"]);
    expect(proofOf(event)).toEqual({ flagKind: "local", ip: "192.0.2.20", missing: "192.0.2.20", windows: false, noShot: false });
    expect(useNotificationStore.getState().notices[0]).toMatchObject({ kind: "proof", missing: "192.0.2.20" });
  });

  it("says whether the host is Windows, by its OS, so the warning can name ipconfig (RAV-311)", async () => {
    const { forge, session } = await seed();
    await fake.hostUpdate(forge.id, { name: "forge", ip: "192.0.2.20", os: "windows" });
    drawPane(session.id, PROOF);
    expect(proofOf(await run(session.id, CAT_PROOF))).toMatchObject({ missing: "192.0.2.20", windows: true });
    await fake.hostUpdate(forge.id, { name: "forge", ip: "192.0.2.20", os: "linux" });
    expect(proofOf(await run(session.id, CAT_PROOF))).toMatchObject({ windows: false });
  });

  it("checks the flag entry's host when there is no Target", async () => {
    const { session } = await seed();
    useTargetStore.getState().reset();
    drawPane(session.id, PROOF);
    const event = await run(session.id, CAT_PROOF);
    expect(proofOf(event)).toMatchObject({ ip: "192.0.2.20", missing: "192.0.2.20" });
  });

  it("draws a session no pane draws off screen, at the flag's rows, and files it as proof (RAV-308)", async () => {
    const { eng, session } = await seed();
    fakeTerminal.print(session.id, `root@forge:~# ip a\r\ninet 192.0.2.20/24\r\nroot@forge:~# cat /root/proof.txt\r\n${PROOF}\r\n`);
    const event = await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    expect(entry!.kind).toBe("flag");
    // The fake's screen (its greeting and these rows) fits on one screen: the active screen is drawn, from row 0.
    expect(await attachmentText(entry!.content.kind === "flag" ? entry!.content.attachmentId! : "")).toBe("offscreen-from-0");
    expect(proofOf(event)).toEqual({ flagKind: "proof", ip: "192.0.2.20", missing: null, windows: false, noShot: false });
    expect(useNotificationStore.getState().notices[0]).toMatchObject({ kind: "proof", missing: null, noShot: false });
  });

  it("an off-screen shot is checked for the IP too", async () => {
    const { session } = await seed();
    fakeTerminal.print(session.id, `root@forge:~# cat /root/proof.txt\r\n${PROOF}\r\n`);
    expect(proofOf(await run(session.id, CAT_PROOF))).toMatchObject({ missing: "192.0.2.20", noShot: false });
  });

  it("draws the flag's rows from scrollback once they have scrolled off the screen", async () => {
    const { eng, session } = await seed();
    const before = "earlier\r\n".repeat(40);
    fakeTerminal.print(session.id, `${before}root@forge:~# cat /root/proof.txt\r\n${PROOF}\r\n${"later\r\n".repeat(60)}`);
    const event = await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    const picture = await attachmentText(entry!.content.kind === "flag" ? entry!.content.attachmentId! : "");
    // Not the active screen, 60 rows below the flag, nor the top of the buffer: the 24 rows ending on the flag's row.
    const top = Number(picture.replace("offscreen-from-", ""));
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(50);
    expect(proofOf(event)).toMatchObject({ noShot: false });
  });

  it("saves the flag with no screenshot, and a proof warning, when no pane draws it and its rows are gone", async () => {
    const { eng, session } = await seed();
    const event = await run(session.id, CAT_PROOF);
    const log = await fake.logList(eng.id);
    expect(log.map((e) => e.kind)).toEqual(["flag"]);
    expect(log[0]!.content.kind === "flag" && log[0]!.content.attachmentId).toBeFalsy();
    expect(proofOf(event)).toEqual({ flagKind: "proof", ip: "192.0.2.20", missing: null, windows: false, noShot: true });
    expect(useNotificationStore.getState().notices[0]).toMatchObject({ kind: "proof", noShot: true });
  });

  it("a failed pane picture falls back to the off-screen draw", async () => {
    const { eng, session } = await seed();
    unregister = registerPane(session.id, { shoot: () => Promise.reject(new Error("no canvas")) });
    fakeTerminal.print(session.id, `${PROOF}\r\n`);
    const event = await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    expect(await attachmentText(entry!.content.kind === "flag" ? entry!.content.attachmentId! : "")).toBe("offscreen-from-0");
    expect(proofOf(event)).toMatchObject({ noShot: false });
  });

  it("a failed pane picture with no off-screen draw shows the warning, not Capture's notice", async () => {
    const { eng, session } = await seed();
    unregister = registerPane(session.id, { shoot: () => Promise.reject(new Error("no canvas")) });
    const event = await run(session.id, CAT_PROOF);
    expect((await fake.logList(eng.id)).map((e) => e.kind)).toEqual(["flag"]);
    expect(proofOf(event)).toMatchObject({ noShot: true });
    expect(useNotificationStore.getState().notices.map((n) => n.kind)).toEqual(["proof"]);
  });

  it("shoots no pane for a command that prints no flag", async () => {
    const { session } = await seed();
    const shoot = drawPane(session.id, "anything");
    const event = await run(session.id, { command: "id", output: "uid=0(root)" });
    expect(shoot).not.toHaveBeenCalled();
    expect(proofOf(event)).toBeUndefined();
  });

  it("takes the shot when the command finished, not when a later drain gets to it", async () => {
    const { eng, session } = await seed();
    const shoot = drawPane(session.id, `${PROOF}\ninet 192.0.2.20/24`, "at-finish");
    const id = fakeTerminal.finish(session.id, CAT_PROOF);
    await vi.waitFor(() => expect(shoot).toHaveBeenCalledTimes(1));
    // The pane moves on before the drain files the flag.
    shoot.shows("cleared", "later");
    await drainCaptured(qc);
    const event = useCaptureStore.getState().events.find((e) => e.commandId === id)!;
    const [entry] = await fake.logList(eng.id);
    expect(await attachmentText(entry!.content.kind === "flag" ? entry!.content.attachmentId! : "")).toBe("at-finish");
    expect(proofOf(event)).toMatchObject({ missing: null });
    expect(shoot).toHaveBeenCalledTimes(1);
  });

  it("keeps the shot of a flag wider than the pane, which wraps over two rows", async () => {
    const { eng, session } = await seed();
    drawPane(session.id, `root@forge:~# cat /root/proof.txt\n${PROOF.slice(0, 20)}\n${PROOF.slice(20)}\ninet 192.0.2.20/24`);
    const event = await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    expect(entry!.content.kind === "flag" && entry!.content.attachmentId).toBeTruthy();
    expect(proofOf(event)).toMatchObject({ missing: null });
  });

  it("a pane shot that no longer shows the flag gives way to the off-screen draw, from scrollback", async () => {
    const { eng, session } = await seed();
    drawPane(session.id, "kali@kali$ clear");
    fakeTerminal.print(session.id, `${PROOF}\r\n`);
    const event = await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    expect(await attachmentText(entry!.content.kind === "flag" ? entry!.content.attachmentId! : "")).toBe("offscreen-from-0");
    expect(proofOf(event)).toMatchObject({ noShot: false });
  });

  it("files a flag without a shot, with the warning, when neither the pane nor the buffer shows the flag", async () => {
    const { eng, session } = await seed();
    drawPane(session.id, "kali@kali$ clear");
    const event = await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    expect(entry!.content.kind === "flag" && entry!.content.attachmentId).toBeFalsy();
    expect(proofOf(event)).toMatchObject({ noShot: true, missing: null });
  });

  it("takes no pane shot for a flag that finished before Capture was listening (a reload); the drain draws it off screen", async () => {
    const { eng, session } = await seed();
    const shoot = drawPane(session.id, PROOF);
    fakeTerminal.print(session.id, `${PROOF}\r\n`);
    unlisten();
    const event = await run(session.id, CAT_PROOF);
    expect(shoot).not.toHaveBeenCalled();
    expect((await fake.logList(eng.id)).map((e) => e.kind)).toEqual(["flag"]);
    expect(proofOf(event)).toMatchObject({ noShot: false });
  });

  it("a lock forgets the shots not yet filed; the unlock's drain draws the flag off screen from what the session holds", async () => {
    const { eng, session } = await seed();
    const shoot = drawPane(session.id, PROOF);
    fakeTerminal.print(session.id, `${PROOF}\r\n`);
    fakeTerminal.finish(session.id, CAT_PROOF);
    await vi.waitFor(() => expect(shoot).toHaveBeenCalledTimes(1));
    forgetFlagShots();
    unregister?.();
    unregister = null;
    await drainCaptured(qc);
    const [entry] = await fake.logList(eng.id);
    expect(await attachmentText(entry!.content.kind === "flag" ? entry!.content.attachmentId! : "")).toBe("offscreen-from-0");
  });

  it("a flag filed on unlock whose rows a lock's wipe dropped is saved with the warning", async () => {
    const { eng, session } = await seed();
    const shoot = drawPane(session.id, PROOF);
    fakeTerminal.finish(session.id, CAT_PROOF);
    await vi.waitFor(() => expect(shoot).toHaveBeenCalledTimes(1));
    forgetFlagShots();
    unregister?.();
    unregister = null;
    const event = await (async () => {
      await drainCaptured(qc);
      return useCaptureStore.getState().events.at(-1)!;
    })();
    const [entry] = await fake.logList(eng.id);
    expect(entry!.content.kind === "flag" && entry!.content.attachmentId).toBeFalsy();
    expect(proofOf(event)).toMatchObject({ noShot: true });
  });

  it("changes nothing with Session Capture off: no shot, no entry, no notice", async () => {
    const { eng, session } = await seed();
    const shoot = drawPane(session.id, `${PROOF}\n192.0.2.20`);
    await setCaptureOn(qc, eng.id, false);
    const event = await run(session.id, CAT_PROOF);
    expect(event).toMatchObject({ outcome: "skipped", reason: "off" });
    expect(shoot).not.toHaveBeenCalled();
    expect(await fake.logList(eng.id)).toEqual([]);
    expect(useNotificationStore.getState().notices).toEqual([]);
  });

  it("Retake puts a new screenshot in the old one's place, keeping its id", async () => {
    const { eng, session } = await seed();
    drawPane(session.id, PROOF);
    await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    const attachmentId = entry!.content.kind === "flag" ? entry!.content.attachmentId! : "";
    await retakeProof(qc, entry!.id, new Blob(["shot-2"], { type: "image/png" }));
    const [after] = await fake.logList(eng.id);
    expect(after!.content).toMatchObject({ kind: "flag", attachmentId, value: PROOF });
    expect(await attachmentText(attachmentId)).toBe("shot-2");
  });

  it("Undo removes the flag entry and its screenshot", async () => {
    const { eng, session } = await seed();
    drawPane(session.id, `${PROOF}\n192.0.2.20`);
    const event = await run(session.id, CAT_PROOF);
    const [entry] = await fake.logList(eng.id);
    const attachmentId = entry!.content.kind === "flag" ? entry!.content.attachmentId! : "";
    await undoCaptured(qc, eng.id, event.outcome === "filed" ? event.entryId : "");
    expect(await fake.logList(eng.id)).toEqual([]);
    await expect(fake.attachmentGet(attachmentId)).rejects.toThrow();
  });
});
