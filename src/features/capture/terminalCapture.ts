import type { QueryClient } from "@tanstack/react-query";
import { captureSkip, terminalBlock, terminalDraft, type CaptureSkip, type DraftInput } from "../../engines/capture";
import { currentLibrary } from "../../engines/library/store";
import { api } from "../../lib/api";
import { reportError } from "../../lib/lockSignal";
import { storeChanged } from "../../lib/storeChange";
import { RavenError, type ErrorCode } from "../../types/errors";
import type { ExtractionSummary } from "../../types/log";
import type { CapturedCommand } from "../../types/terminal";
import { entryChanged, EntryChangeError } from "../log/entryChange";
import { undoExtraction } from "../log/extractions";
import { finishCapture, saveCapture, type CaptureEdits } from "./saveCapture";
import { useCaptureStore } from "./useCaptureStore";

// Capture (GLOSSARY, docs/specs/terminal.md §7): each finished terminal command becomes a Log entry, on the host it
// touched or at engagement level, while the engagement's Capture setting is on. Rust queues the commands its shell's
// signed marks finish (src-tauri/src/terminal/capture.rs); this files them with the log entry tab's own rules:
// the same draft, attribution, interpreters and save.

/** What the Log entry says when the command's output began before what the terminal still held. */
export const OUTPUT_CUT_SHORT =
  "Output cut short: its start scrolled out of the terminal before the command finished, so this is what was left.";

/** What became of one finished command. */
export type CaptureOutcome =
  /** Filed as `entryId`. `summary` is what its output filed (null: nothing); `error` a step after the save that
   *  failed (the entry stays, as a log entry tab save's would). */
  | { outcome: "filed"; entryId: string; hostIds: string[]; summary: ExtractionSummary | null; error: string | null }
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
 * from the log entry tab's attribution, where `$RHOST` names the session's pinned host; the pin is never a fallback.
 * A command is filed once: the entry keeps the command's key, and a command already in the Log (its save outlived a
 * reload before the ack) is reported as filed again, without a second entry. Its interpreters run again only when
 * a reload, a lock or another failure a retry can mend cut them off before they finished, so what its output proves
 * is filed once (RAV-142, RAV-155).
 */
export async function fileCaptured(qc: QueryClient, command: CapturedCommand): Promise<CaptureOutcome> {
  try {
    const already = await api.logByCaptureKey(command.key);
    if (already && (await api.logInterpreted(already.id))) {
      const extraction = await api.extractionGet(already.id);
      const summary = extraction && !extraction.undoneAt ? extraction.summary : null;
      return { outcome: "filed", entryId: already.id, hostIds: already.hostIds, summary, error: null };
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
    };
    const draft = terminalDraft(draftInput);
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
      const { entry, summary } = already
        ? await finishCapture(qc, { engagementId: engagement.id, entry: already, draft, draftInput, hosts })
        : await saveCapture(qc, {
            engagementId: engagement.id,
            draft,
            draftInput,
            edits,
            image: null,
            hosts,
            source: "terminal",
            captureKey: command.key,
          });
      return { outcome: "filed", entryId: entry.id, hostIds: entry.hostIds, summary, error: null };
    } catch (e) {
      if (e instanceof EntryChangeError) {
        // Saved, but its interpreters didn't finish, and a retry could finish them: the command waits, and the next
        // drain finds the entry by its key and runs them on it (RAV-155).
        if (e.unfinished && !FINAL_FAILURES.includes(e.code)) return { outcome: "failed", code: e.code, error: e.message };
        // Saved, but a step after it failed: the entry stays, and so does what it filed.
        const saved = await api.logList(engagement.id).then((log) => log.find((x) => x.id === e.entryId)).catch(() => undefined);
        return { outcome: "filed", entryId: e.entryId, hostIds: saved?.hostIds ?? edits.hostIds, summary: e.summary, error: e.message };
      }
      throw e;
    }
  } catch (e) {
    reportError(e);
    const error = RavenError.from(e);
    return { outcome: "failed", code: error.code, error: error.message };
  }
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
      const outcome = await fileCaptured(qc, command);
      // Kept, in order, for the next drain.
      if (outcome.outcome === "failed" && !FINAL_FAILURES.includes(outcome.code)) return;
      try {
        await api.terminalFinishedAck([command.id]);
      } catch (e) {
        // Rust still holds it: stop here, in order. The next drain finds its entry by key and files nothing new.
        reportError(e);
        return;
      }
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
