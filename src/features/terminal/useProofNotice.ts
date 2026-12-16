import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { missingIp, NO_SHOT_TEXT, proofNoticeText, proofWarningText } from "../../engines/capture/proofShot";
import { whereText } from "../../engines/terminal/captureNotice";
import { api } from "../../lib/api";
import { shortHostLabel } from "../../lib/hostName";
import { reportError } from "../../lib/lockSignal";
import { storeChanged } from "../../lib/storeChange";
import { RavenError } from "../../types/errors";
import { imageAttachment } from "../capture/imagePaste";
import { useHosts } from "../hosts/queries";
import { useNotificationStore, type Notice } from "../workspace/useNotificationStore";
import { isDrawn, shootSession, usePaneShots } from "./paneShots";
import { useCaptureNotice } from "./useCaptureNotice";

type ProofNoticeOf = Extract<Notice, { kind: "proof" }>;

/** A proof's notice as its toast and its Notifications row show it (design spec §2.3). */
export interface ProofNotice {
  /** "proof.txt captured to forge, with a screenshot", or with the IP or the screenshot missing its warning, as one line
   *  of text. */
  text: string;
  /** The IP the screenshot doesn't show, or null when it shows it. */
  missing: string | null;
  /** Whether the flag was saved with no screenshot (RAV-308). */
  noShot: boolean;
  /** Whether the flag's host is Windows: the warning then says `ipconfig`, not `ip a`. */
  windows: boolean;
  /** Its Undo while the entry can still be undone, as a capture's. */
  canUndo: boolean;
  undoing: boolean;
  undo: () => Promise<boolean>;
  /** Whether a pane draws the flag's session, so Retake has something to shoot. */
  canRetake: boolean;
  retaking: boolean;
  /** Shoots the pane again, puts the new shot in the old one's place, and checks it again. Resolves false on failure. */
  retake: () => Promise<boolean>;
}

/** What Capture's proof did (§2.3): its text, its Undo, and while the IP or the screenshot is missing its Retake. */
export function useProofNotice(notice: ProofNoticeOf): ProofNotice {
  const qc = useQueryClient();
  const { event, missing, noShot } = notice;
  const hosts = useHosts(event.engagementId).data;
  const names = useMemo(() => (hosts ? new Map(hosts.map((h) => [h.id, shortHostLabel(h)])) : null), [hosts]);
  const capture = useCaptureNotice(event);
  const canRetake = usePaneShots(isDrawn(event.sessionId));
  const [retaking, setRetaking] = useState(false);
  const flagKind = event.proof?.flagKind ?? "proof";
  const windows = event.proof?.windows ?? false;

  const retake = async () => {
    setRetaking(true);
    try {
      const shot = shootSession(event.sessionId);
      if (!shot) throw new RavenError("not_found", "The session's terminal isn't showing, so there's nothing to retake");
      const taken = await shot;
      await retakeProof(qc, event.entryId, taken.png);
      useNotificationStore.getState().retaken(notice.id, missingIp(taken.text, event.proof?.ip ?? null));
      return true;
    } catch (e) {
      reportError(e);
      return false;
    } finally {
      setRetaking(false);
    }
  };

  return {
    text: noShot
      ? NO_SHOT_TEXT
      : missing
        ? proofWarningText(missing, windows)
        : proofNoticeText(flagKind, whereText(event.hostIds, names)),
    missing,
    noShot,
    windows,
    canUndo: capture.canUndo,
    undoing: capture.undoing,
    undo: capture.undo,
    canRetake,
    retaking,
    retake,
  };
}

/** Retake's save: the flag entry's screenshot becomes `png`, and what shows it reads it again. */
export async function retakeProof(qc: QueryClient, entryId: string, png: Blob): Promise<void> {
  const entry = await api.logFlagSetImage(entryId, await imageAttachment(png));
  const attachmentId = entry.content.kind === "flag" ? entry.content.attachmentId : null;
  // Pictures are cached for good by id, and a stored one keeps its id.
  if (attachmentId) await qc.invalidateQueries({ queryKey: ["attachment", attachmentId] });
  await storeChanged(qc, { entity: "logEntry", id: entry.id, change: "updated" });
}
