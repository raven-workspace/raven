import type { QueryClient } from "@tanstack/react-query";
import {
  captureSkip,
  findFlagInPaste,
  missingIp,
  printedLines,
  proofIp,
  proofOnWindows,
  terminalBlock,
  terminalDraft,
  type CaptureSkip,
  type DraftInput,
} from "../../engines/capture";
import { currentLibrary } from "../../engines/library/store";
import { api } from "../../lib/api";
import { reportError } from "../../lib/lockSignal";
import { storeChanged } from "../../lib/storeChange";
import { RavenError, type ErrorCode } from "../../types/errors";
import type { ExtractionSummary, FlagKind, NewAttachment } from "../../types/log";
import type { CapturedCommand, FinishedEvent } from "../../types/terminal";
import { entryChanged, EntryChangeError } from "../log/entryChange";
import { undoExtraction } from "../log/extractions";
import { shootOffscreen } from "../terminal/offscreenShot";
import { shootSession, type PaneShot } from "../terminal/paneShots";
import { useTargetStore } from "../workspace/useTargetStore";
import { imageAttachment } from "./imagePaste";
import { forgetSessionVariables, takeInVariables, variablesFor } from "./sessionVariables";
import { finishCapture, saveCapture, type CaptureEdits } from "./saveCapture";
import { useCaptureStore } from "./useCaptureStore";

// Capture (GLOSSARY, docs/specs/terminal.md §7): each finished terminal command becomes a Log entry, on the host it
// touched or at engagement level, while the engagement's Capture setting is on. Rust queues the commands its shell's
// signed marks finish (src-tauri/src/terminal/capture.rs); this files them with the log entry tab's own rules:
// the same draft, attribution, interpreters and save.

/** What the Log entry says when the command's output began before what the terminal still held. */
export const OUTPUT_CUT_SHORT =
  "Output cut short: its start scrolled out of the terminal before the command finished, so this is what was left.";

/**
 * A flag Capture filed (Proof, design spec §2.3): which flag, the IP the shot must show (null: no host IP to check),
 * that IP when the shot's text doesn't show it, whether the host is Windows (its warning then says `ipconfig`), and
 * whether it was saved without a screenshot because none could be made (RAV-308): its warning then says so, and
 * `missing` is null, there being no shot to check.
 */
export interface FiledProof {
  flagKind: FlagKind;
  ip: string | null;
  missing: string | null;
  windows: boolean;
  noShot: boolean;
}

/** What became of one finished command. */
export type CaptureOutcome =
  /** Filed as `entryId`. `summary` is what its output filed (null: nothing), and `lines` the lines of its output
   *  (0-based, as printed) that was read from, which the pane marks (design spec §2.3); `error` a step after the save
   *  that failed (the entry stays, as a log entry tab save's would); `proof` set when it is a flag saved with its
   *  pane's screenshot. */
  | {
      outcome: "filed";
      entryId: string;
      hostIds: string[];
      summary: ExtractionSummary | null;
      lines: number[];
      error: string | null;
      proof?: FiledProof;
    }
  /** Not filed: Capture is off for the engagement, or the skip list caught it. */
  | { outcome: "skipped"; reason: CaptureSkip | "off" }
  /** Not filed: the save failed before the entry existed, or after it but before its interpreters finished.
   *  `code` says whether a retry could work. */
  | { outcome: "failed"; code: ErrorCode; error: string };

/**
 * Failures no retry can mend: the engagement or a host is gone, or the store refused the entry. A command that fails
 * so is acknowledged, and recorded as failed; any other failure (a lock, an I/O error) leaves it waiting.
 */
const FINAL_FAILURES: readonly ErrorCode[] = ["not_found", "validation", "conflict"];

/**
 * Files one finished command, unless Capture is off for its engagement or the skip list catches it. Its host comes
 * from the log entry tab's attribution, where `$RHOST` names the session's pinned host and a variable its shell set on an
 * earlier line names what it was set to (RAV-377); the pin is never a fallback.
 * A command is filed once: the entry keeps the command's key, and a command already in the Log (its save outlived a
 * reload before the ack) is reported as filed again, without a second entry. Its interpreters run again only when
 * a reload, a lock or another failure a retry can mend cut them off before they finished, so what its output proves
 * is filed once (RAV-142, RAV-155).
 *
 * `shot` is the command's pane as it looked when the command finished (`shootFinished`). A flag the command printed is
 * saved with it as its screenshot, and its proof says whether the shot shows the host's IP (design spec §2.3). Without
 * one that shows the flag (it finished behind the lock, the picture failed, or the pane has moved on), the session is
 * drawn off screen at the flag's rows now (RAV-308). When that can't be made either, the flag is saved without a
 * screenshot, and its proof says so.
 */
export async function fileCaptured(
  qc: QueryClient,
  command: CapturedCommand,
  shot: Promise<PaneShot | null> | null = null,
): Promise<CaptureOutcome> {
  try {
    const already = await api.logByCaptureKey(command.key);
    if (already && (await api.logInterpreted(already.id))) {
      const extraction = await api.extractionGet(already.id);
      const summary = extraction && !extraction.undoneAt ? extraction.summary : null;
      // Filed before a reload: which lines its interpreters read isn't kept, and the pane's redraw carries no marks.
      return { outcome: "filed", entryId: already.id, hostIds: already.hostIds, summary, lines: [], error: null };
    }
    const engagement = await api.engagementGet(command.engagementId);
    // A saved entry is finished whatever the setting is now: Capture was on, and the skip list passed it, when it saved.
    if (!already) {
      if (!engagement.captureOn) return { outcome: "skipped", reason: "off" };
      const skip = captureSkip(command);
      if (skip) return { outcome: "skipped", reason: skip };
    }

    const [hosts, settings] = await Promise.all([api.hostsList(engagement.id), api.settingsGet()]);
    const block = terminalBlock(command);
    const pinned = hosts.find((h) => h.id === command.hostId);
    const draftInput: DraftInput = {
      text: block.output ? `${block.command}\n${block.output}` : block.command,
      image: null,
      kind: "command",
      hosts: hosts.map((h) => ({ id: h.id, name: h.name, ip: h.ip, column: h.boardColumn })),
      scope: engagement.scopeCidrs,
      domain: engagement.domain ?? "",
      machines: settings.machines,
      lastRanOn: engagement.lastRanOn,
      library: currentLibrary().commands,
      blocks: [block],
      sessionHost: pinned ? { id: pinned.id, name: pinned.name, ip: pinned.ip } : null,
      caughtShell: command.caughtShell,
      ...(await variablesFor(command)),
    };
    const draft = terminalDraft(draftInput);
    const flag = draft.kind === "flag" && draft.content.kind === "flag" && !already ? draft.content : null;
    // A shot that no longer shows the flag isn't its proof. The pane's rows keep a soft wrap as a row break, so a flag
    // wider than the pane is looked for with the breaks taken out.
    const showsFlag = (taken: PaneShot | null): PaneShot | null =>
      taken && flag && taken.text.replace(/\n/g, "").includes(flag.value) ? taken : null;
    const proofShot = flag
      ? (showsFlag(await settled(shot)) ?? showsFlag(await settled(shootOffscreen(command.sessionId, flag.value))))
      : null;
    const image: NewAttachment | null = proofShot ? await imageAttachment(proofShot.png).catch(reportNull) : null;
    const proofOf = (hostIds: readonly string[]): FiledProof | undefined => {
      if (!flag || draft.content.kind !== "flag") return undefined;
      const target = useTargetStore.getState().byEngagement[engagement.id] ?? null;
      const ip = proofIp(hosts, target, hostIds);
      const windows = proofOnWindows(hosts, target, hostIds);
      const shown = image && proofShot;
      return { flagKind: draft.content.flagKind, ip, missing: shown ? missingIp(proofShot.text, ip) : null, windows, noShot: !shown };
    };
    const edits: CaptureEdits = {
      kind: draft.kind,
      title: draft.title,
      titleEdited: false,
      hostIds: draft.hostIds,
      ranOn: draft.ranOn,
      observations: command.outputCutShort ? OUTPUT_CUT_SHORT : "",
      returnedNothing: false,
      private: false,
      content: draft.content,
    };
    try {
      const { entry, summary, lines } = already
        ? await finishCapture(qc, { engagementId: engagement.id, entry: already, draft, draftInput, hosts })
        : await saveCapture(qc, {
            engagementId: engagement.id,
            draft,
            draftInput,
            edits,
            image,
            hosts,
            source: "terminal",
            captureKey: command.key,
          });
      const proof = proofOf(entry.hostIds);
      return {
        outcome: "filed", entryId: entry.id, hostIds: entry.hostIds, summary, lines: markedLines(command, lines), error: null,
        ...(proof ? { proof } : {}),
      };
    } catch (e) {
      if (e instanceof EntryChangeError) {
        // Saved, but its interpreters didn't finish, and a retry could finish them: the command waits, and the next
        // drain finds the entry by its key and runs them on it (RAV-155).
        if (e.unfinished && !FINAL_FAILURES.includes(e.code)) return { outcome: "failed", code: e.code, error: e.message };
        // Saved, but a step after it failed: the entry stays, and so does what it filed.
        const saved = await api.logList(engagement.id).then((log) => log.find((x) => x.id === e.entryId)).catch(() => undefined);
        const hostIds = saved?.hostIds ?? edits.hostIds;
        const proof = proofOf(hostIds);
        return {
          outcome: "filed", entryId: e.entryId, hostIds, summary: e.summary, lines: markedLines(command, e.lines), error: e.message,
          ...(proof ? { proof } : {}),
        };
      }
      throw e;
    }
  } catch (e) {
    reportError(e);
    const error = RavenError.from(e);
    return { outcome: "failed", code: error.code, error: error.message };
  }
}

/**
 * The lines of what a command printed that the pane marks, from the lines of its Log entry's output that something was
 * filed from. None when its output was cut short: Rust's text then starts after the pane's first output row, so its
 * line numbers would mark the wrong rows.
 */
function markedLines(command: CapturedCommand, lines: readonly number[]): number[] {
  return command.outputCutShort ? [] : printedLines(command.output, lines);
}

/** A shot once taken, or null when there was none or it failed (reported). */
async function settled(shot: Promise<PaneShot | null> | null): Promise<PaneShot | null> {
  return shot ? shot.catch(reportNull) : null;
}

function reportNull(e: unknown): null {
  reportError(e);
  return null;
}

/** The pane shots of finished commands that printed a flag, by Rust's number, taken as each finished. */
const flagShots = new Map<number, Promise<PaneShot | null>>();

/**
 * A command finished (Rust's event): when it printed a flag, Capture is on for its engagement and the skip list passes
 * it, its pane is shot now, while it still shows the flag (Proof, design spec §2.3), for the drain to file with it.
 * A session no pane draws is drawn off screen at the flag's rows instead (RAV-308). Outside the drain's chain, so a
 * drain still filing an earlier command never delays the shot. Any other command, or a locked vault, takes no shot.
 */
export function shootFinished(event: FinishedEvent): void {
  const shot = (async (): Promise<PaneShot | null> => {
    const [pending, engagement] = await Promise.all([api.terminalFinishedPending(), api.engagementGet(event.engagementId)]);
    const command = pending.find((c) => c.id === event.commandId);
    if (!command || !engagement.captureOn || captureSkip(command)) return null;
    const block = terminalBlock(command);
    const flag = findFlagInPaste(block.output ? `${block.command}\n${block.output}` : block.command);
    if (!flag) return null;
    const pane = shootSession(event.sessionId);
    return pane ? await pane : await shootOffscreen(event.sessionId, flag.value);
  })().catch(reportNull);
  flagShots.set(event.commandId, shot);
}

/** The vault locked: a shot is engagement data, so the ones not yet filed go. Their flags are drawn off screen when
 *  the unlock files them, from what the session still holds then (RAV-308). */
export function forgetFlagShots(): void {
  flagShots.clear();
}

/** Drains are one at a time, so two wakes never file a command twice or out of order. */
let draining: Promise<void> = Promise.resolve();

/**
 * Files every finished command Rust holds, in order, recording what became of each in the capture store. Rust keeps a
 * command until it is acknowledged here, once filed or deliberately skipped, so a lock, a reload or a failed save
 * mid-way leaves it, and the ones after it, waiting for the next drain: the next finished command, or the unlock.
 * One whose entry was saved before the interruption is found by its key then: its interpreters finish, if the
 * interruption cut them off, and it is acknowledged.
 */
export function drainCaptured(qc: QueryClient): Promise<void> {
  draining = draining.then(async () => {
    let commands: CapturedCommand[];
    try {
      commands = Array.from(await api.terminalFinishedPending());
    } catch (e) {
      // Locked, or no terminal in this build: nothing was read, and everything keeps waiting.
      reportError(e);
      return;
    }
    for (const command of commands) {
      const outcome = await fileCaptured(qc, command, flagShots.get(command.id) ?? null);
      // Kept, in order, for the next drain.
      if (outcome.outcome === "failed" && !FINAL_FAILURES.includes(outcome.code)) return;
      try {
        await api.terminalFinishedAck([command.id]);
      } catch (e) {
        // Rust still holds it: stop here, in order. The next drain finds its entry by key and files nothing new.
        reportError(e);
        return;
      }
      flagShots.delete(command.id);
      // Only now, once, in order: a retried command reads its shell's variables as they were before it.
      await takeInVariables(command);
      useCaptureStore.getState().record({
        commandId: command.id,
        sessionId: command.sessionId,
        engagementId: command.engagementId,
        ...outcome,
      });
    }
  });
  return draining;
}

/**
 * A session ended (its shell exited, or its tab closed): its shells' variables go (RAV-377), after the drain under way,
 * so the commands it finished before it ended still read them.
 */
export function sessionEnded(sessionId: string): Promise<void> {
  draining = draining.then(() => forgetSessionVariables(sessionId));
  return draining;
}

/**
 * Undo for a captured entry: reverses what its output filed, then deletes the entry, so the command leaves no trace
 * in the Log. Records the undo in the capture store.
 */
export async function undoCaptured(qc: QueryClient, engagementId: string, entryId: string): Promise<void> {
  const extraction = await api.extractionGet(entryId);
  if (extraction && !extraction.undoneAt) await undoExtraction(qc, entryId);
  await entryChanged({ qc, engagementId, change: { change: "deleted", id: entryId } });
  useCaptureStore.getState().undone(entryId);
}

/** Turns Capture on or off for the engagement. */
export async function setCaptureOn(qc: QueryClient, engagementId: string, on: boolean): Promise<void> {
  await api.engagementSetCapture(engagementId, on);
  await storeChanged(qc, { entity: "engagement", id: engagementId, change: "updated" });
}

/** Turns "Clear terminal history on every lock" on or off for the engagement (terminal spec §6, SR-5 and SR-7). */
export async function setClearTerminalOnLock(qc: QueryClient, engagementId: string, on: boolean): Promise<void> {
  await api.engagementSetClearTerminalOnLock(engagementId, on);
  await storeChanged(qc, { entity: "engagement", id: engagementId, change: "updated" });
}
