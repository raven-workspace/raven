import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { screenshotNoticeText } from "../../engines/terminal/captureNotice";
import { shortHostLabel } from "../../lib/hostName";
import { reportError } from "../../lib/lockSignal";
import { useHosts } from "../hosts/queries";
import { entryChanged } from "../log/entryChange";
import { editInLog } from "../log/editInLog";
import { useLog } from "../log/queries";
import type { SavedShot } from "../workspace/useNotificationStore";

/** A pane screenshot's notice as its toast and its Notifications row show it. */
export interface ScreenshotNotice {
  /** "Screenshot saved to forge". */
  text: string;
  /** Whether its entry is still in the log, so Edit and Undo still have something to act on. */
  saved: boolean;
  /** While an Undo runs. */
  undoing: boolean;
  /** Deletes the entry. Resolves true once it is done, false when it failed (the error is reported, and Undo stays). */
  undo: () => Promise<boolean>;
  /**
   * Opens the entry in the engagement log, filtered to its host, with the entry open and its edit open in Caption. The
   * per-host log tab ("Log: forge", §2.7) isn't built yet; this is develop's log, as RAV-221 asks for until it is.
   */
  edit: () => void;
}

/** What Screenshot pane saved, for its notice (design spec §2.3): its text, Edit, and Undo. */
export function useScreenshotNotice(shot: SavedShot): ScreenshotNotice {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const hosts = useHosts(shot.engagementId).data;
  const names = useMemo(() => (hosts ? new Map(hosts.map((h) => [h.id, shortHostLabel(h)])) : null), [hosts]);
  const saved = useLog(shot.engagementId).data?.some((e) => e.id === shot.entryId) ?? false;
  const [undoing, setUndoing] = useState(false);

  const undo = async () => {
    setUndoing(true);
    try {
      await entryChanged({ qc, engagementId: shot.engagementId, change: { change: "deleted", id: shot.entryId } });
      return true;
    } catch (e) {
      reportError(e);
      return false;
    } finally {
      setUndoing(false);
    }
  };

  const edit = () => {
    const to = editInLog(shot.engagementId, shot.hostIds[0] ?? null, shot.entryId);
    void navigate(to.to, { state: to.state });
  };

  return { text: screenshotNoticeText(shot.hostIds, names), saved, undoing, undo, edit };
}
