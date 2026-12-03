import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { noticeText } from "../../engines/terminal/captureNotice";
import { reportError } from "../../lib/lockSignal";
import { undoCaptured } from "../capture/terminalCapture";
import { useCaptureStore } from "../capture/useCaptureStore";
import { useHosts } from "../hosts/queries";
import { useCaptureNoticeStore, type FiledEvent } from "./useCaptureNoticeStore";

/** A capture notice as its toast and its Notifications row show it. */
export interface CaptureNotice {
  /** "3 services updated on forge", or "Captured to forge" when its output filed nothing. */
  text: string;
  /** Whether the entry can still be undone: it hasn't been, and the capture store still holds its event. */
  canUndo: boolean;
  /** While an Undo runs. */
  undoing: boolean;
  /** Removes the Log entry and what its output filed (`undoCaptured`), and with them the command's marks. Resolves
   *  true once it is done, false when it failed (the error is reported, and Undo stays). */
  undo: () => Promise<boolean>;
}

/**
 * What Capture did with one finished command, for its notice (design spec §2.3): its text, and its Undo while the
 * entry can still be undone.
 */
export function useCaptureNotice(event: FiledEvent): CaptureNotice {
  const qc = useQueryClient();
  const hosts = useHosts(event.engagementId).data;
  const names = useMemo(() => (hosts ? new Map(hosts.map((h) => [h.id, h.name])) : null), [hosts]);
  const canUndo = useCaptureStore((s) => s.events.some((e) => e.outcome === "filed" && e.entryId === event.entryId));
  const [undoing, setUndoing] = useState(false);

  const undo = async () => {
    setUndoing(true);
    try {
      await undoCaptured(qc, event.engagementId, event.entryId);
      useCaptureNoticeStore.getState().undo(event.sessionId, event.commandId);
      return true;
    } catch (e) {
      reportError(e);
      return false;
    } finally {
      setUndoing(false);
    }
  };

  return { text: noticeText(event, names), canUndo, undoing, undo };
}
