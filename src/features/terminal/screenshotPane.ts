import type { QueryClient } from "@tanstack/react-query";
import { proofShotFlag, screenshotFileName } from "../../engines/capture/index";
import type { Host } from "../../types/host";
import type { LogEntry } from "../../types/log";
import { saveScreenshot } from "../log/saveScreenshot";
import { useNotificationStore } from "../workspace/useNotificationStore";
import type { TerminalHandle } from "./TerminalView/TerminalView";

/**
 * Screenshot pane (design spec §2.3): the pane as it looks now becomes a screenshot log entry on the Target host (on
 * the engagement when there is none), timed now, so the report's time window puts it beside the command. It doesn't
 * depend on Session Capture. Its file is named as a pasted screenshot's is (`<ip>_<stage>_shot.png`, or the proof name
 * right after a flag), from the Target's details and the log as the panel has them (`host` and `log`; a name already taken gets a number). Its notice is a toast above the
 * Bell, with Edit and Undo.
 *
 * Rejects when no image or no entry was made. Once the entry is saved, a step after it that failed (the checklist
 * sync, say) is reported by rejecting with that `EntryChangeError`, after the notice: the screenshot stays saved.
 */
export async function screenshotPane(
  qc: QueryClient,
  engagementId: string,
  pane: TerminalHandle,
  target: { id: string; host: Host | null } | null,
  log: readonly LogEntry[],
): Promise<void> {
  const image = await pane.screenshot();
  const host = target?.host ?? null;
  const fileName = screenshotFileName({
    ip: host?.ip ?? null,
    hostName: host?.name ?? null,
    column: host?.boardColumn ?? null,
    caption: "",
    mime: "image/png",
    flag: proofShotFlag(log, host?.id ?? null, Date.now()),
    taken: new Set(log.flatMap((e) => (e.content.kind === "screenshot" ? [e.content.fileName] : []))),
  });
  const hostIds = target ? [target.id] : [];
  const { entry, failed } = await saveScreenshot(qc, engagementId, hostIds, new File([image], fileName, { type: "image/png" }));
  useNotificationStore.getState().notify({ kind: "screenshot", shot: { engagementId, entryId: entry.id, hostIds } });
  if (failed) throw failed;
}
