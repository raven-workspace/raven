import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../lib/api";
import type { CloseOutPlan, Engagement, EngagementStatus } from "../../types/engagement";
import { CloseOutDialog } from "./CloseOutDialog/CloseOutDialog";
import { engagementSaved } from "./queries";

/** The close-out prompt showing: its engagement and plan, and the actions button that gets focus back on Cancel. */
interface CloseOut {
  engagement: Engagement;
  plan: CloseOutPlan;
  trigger: HTMLElement | null;
}

/**
 * Archive and Unarchive for the Engagements view's actions menu (design §4.9), the only place they live. Archive reads
 * the close-out plan first (RAV-119): with files in the engagement folder it opens the close-out prompt; with an empty
 * or missing folder it archives at once. Unarchive never asks.
 *
 * `message` is what to say after one of them: why it failed, or that the files were stored but the folder couldn't be
 * deleted. `dialog` is the close-out prompt, for the view to render.
 */
export function useArchive() {
  const qc = useQueryClient();
  const [closeOut, setCloseOut] = useState<CloseOut | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const setStatus = useMutation({
    mutationFn: ({ e, status }: { e: Engagement; status: EngagementStatus }) => api.engagementSetStatus(e.id, status),
    onSuccess: (saved) => void engagementSaved(qc, saved),
    onError: (err) => setMessage(err.message),
  });
  const readPlan = useMutation({
    mutationFn: ({ e }: { e: Engagement; trigger: HTMLElement | null }) => api.engagementCloseOutPlan(e.id),
    onSuccess: (plan, { e, trigger }) => {
      if (plan.folder) setCloseOut({ engagement: e, plan, trigger });
      else setStatus.mutate({ e, status: "archived" });
    },
    onError: (err, { trigger }) => {
      setMessage(err.message);
      trigger?.focus();
    },
  });
  const busy = setStatus.isPending || readPlan.isPending;

  const archive = (e: Engagement, trigger: HTMLElement | null) => {
    if (busy) return;
    setMessage(null);
    readPlan.mutate({ e, trigger });
  };
  const unarchive = (e: Engagement) => {
    if (busy) return;
    setMessage(null);
    setStatus.mutate({ e, status: "active" });
  };

  const dialog = closeOut && (
    <CloseOutDialog
      key={closeOut.engagement.id}
      engagement={closeOut.engagement}
      plan={closeOut.plan}
      onClose={() => setCloseOut(null)}
      onDone={(m) => {
        setCloseOut(null);
        setMessage(m);
      }}
      onCloseAutoFocus={(ev) => {
        // Cancel leaves the engagement where it was: focus goes back to its actions button. Once archived, the button
        // has moved to Past, and is gone.
        if (closeOut.trigger?.isConnected) {
          ev.preventDefault();
          closeOut.trigger.focus();
        }
      }}
    />
  );

  return { archive, unarchive, message, dialog };
}
