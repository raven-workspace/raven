import { Check, X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { cx } from "../../../lib/cx";
import { reportError } from "../../../lib/lockSignal";
import { Button, IconButton } from "../../../ui/index";
import { undoCaptured } from "../../capture/terminalCapture";
import { useHosts } from "../../hosts/queries";
import { noticeText } from "../../../engines/terminal/captureNotice";
import { useCaptureNoticeStore, type FiledEvent } from "../useCaptureNoticeStore";
import "./CaptureNotice.scss";

export interface CaptureNoticeProps {
  event: FiledEvent;
  className?: string;
  /** Undo worked: the entry and what its output filed are gone. */
  onUndone?: () => void;
  /** X was clicked: the notice is gone, and the entry stays. */
  onDismissed?: () => void;
}

/**
 * "3 services updated on forge", or "Captured to forge" when its output filed nothing, with Undo and X (design spec
 * §2.3): what Capture did with the pane's last command. Undo removes the Log entry and what its output filed
 * (`undoCaptured`), and with it the notice and the command's marks. X ("Dismiss") only takes the notice away.
 */
export function CaptureNotice({ event, className, onUndone, onDismissed }: CaptureNoticeProps) {
  const qc = useQueryClient();
  const hosts = useHosts(event.engagementId).data;
  const names = useMemo(() => (hosts ? new Map(hosts.map((h) => [h.id, h.name])) : null), [hosts]);
  const [undoing, setUndoing] = useState(false);
  const text = noticeText(event, names);

  const undo = async () => {
    setUndoing(true);
    try {
      await undoCaptured(qc, event.engagementId, event.entryId);
      useCaptureNoticeStore.getState().undo(event.sessionId, event.commandId);
      onUndone?.();
    } catch (e) {
      reportError(e);
      setUndoing(false);
    }
  };

  const dismiss = () => {
    useCaptureNoticeStore.getState().dismiss(event.sessionId, event.commandId);
    onDismissed?.();
  };

  return (
    <div role="status" className={cx("capture-notice", className)}>
      <Check size={16} className="capture-notice__icon" aria-hidden />
      <span className="capture-notice__text" title={text}>
        {text}
      </span>
      <Button variant="ghost" size="sm" disabled={undoing} onClick={() => void undo()}>
        Undo
      </Button>
      <IconButton icon={X} label="Dismiss" onClick={dismiss} />
    </div>
  );
}
