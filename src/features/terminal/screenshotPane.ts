import type { QueryClient } from "@tanstack/react-query";
import { proofShotFlag, screenshotFileName } from "../../engines/capture/index";
import { reportError } from "../../lib/lockSignal";
import { RavenError } from "../../types/errors";
import type { Host } from "../../types/host";
import { logNow } from "../log/queries";
import { saveScreenshot } from "../log/saveScreenshot";
import { useNotificationStore } from "../workspace/useNotificationStore";

/** Saves run one at a time, in the order they were taken, so each names its file knowing the ones before it. */
let saving: Promise<void> = Promise.resolve();

/**
 * Screenshot pane (design spec §2.3): `image`, the pane as it looked when the key was pressed, becomes a screenshot
 * log entry on the Target host (on the engagement when there is none), timed now, so the report's time window puts it
 * beside the command. It doesn't depend on Session Capture. Its file is named as a pasted screenshot's is
 * (`<ip>_<stage>_shot.png`, or the proof name right after a flag), against the log as it stands once the saves before
 * it are in, so no two shots share a name.
 *
 * Every outcome is a notice above the Bell: saved, with Edit and Undo; saved, but a step after it failed (the
 * checklist sync, say), with that failure's words and Edit and Undo still; or not saved, with why. Never rejects.
 */
export function screenshotPane(
  qc: QueryClient,
  engagementId: string,
  image: Promise<Blob>,
  target: { id: string; host: Host | null } | null,
): Promise<void> {
  // Taken now; awaited once the saves before it are in. A failure is handled there, not reported as unhandled meanwhile.
  image.catch(() => {});
  const run = saving.then(() => save(qc, engagementId, image, target));
  saving = run;
  return run;
}

async function save(qc: QueryClient, engagementId: string, image: Promise<Blob>, target: { id: string; host: Host | null } | null) {
  const notify = useNotificationStore.getState().notify;
  try {
    const [png, log] = await Promise.all([image, logNow(qc, engagementId)]);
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
    const { entry, failed } = await saveScreenshot(qc, engagementId, hostIds, new File([png], fileName, { type: "image/png" }));
    notify({ kind: "screenshot", shot: { engagementId, entryId: entry.id, hostIds, problem: failed?.message ?? null } });
    if (failed) reportError(failed);
  } catch (e) {
    reportError(e);
    // A locked vault takes every notice away, this one with them.
    const error = RavenError.from(e);
    if (error.code !== "locked") notify({ kind: "screenshot-failed", message: `Couldn't save the screenshot: ${error.message}` });
  }
}
