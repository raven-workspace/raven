import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import type { CloseOutPlan, Engagement, SkippedFile } from "../../../types/engagement";
import { Button, Dialog } from "../../../ui/index";
import { sessionLabel, sessionTitle } from "../../../engines/terminal/panel";
import { formatSize, sessionState } from "../format";
import { engagementSaved } from "../queries";
import { engagementFolderKey } from "../EngagementFolderRow/EngagementFolderRow";
import { storedFilesKey } from "../StoredFiles/StoredFiles";
import "./CloseOutDialog.scss";

export const closeOutPlanKey = (engagementId: string) => ["engagement-close-out", engagementId] as const;

/** While a session is open, how often the prompt looks again, so closing it enables Move and delete. */
export const SESSION_POLL_MS = 2000;

export const SESSIONS_NOTE = "Raven won't move files a running tool may still be writing.";
export const LARGE_NOTE = "That's over 1 GB: moving it takes a while, and the vault grows by as much.";

const SKIP_REASON: Record<SkippedFile["reason"], string> = {
  tooLarge: "over 200 MB",
  notAFile: "not a file",
  name: "name Raven can't store",
};

/** "1 file", "6 files". */
const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** "Close the engagement's 2 open terminal sessions first." */
const closeSessions = (n: number) =>
  `Close the engagement's ${n === 1 ? "open terminal session" : `${n} open terminal sessions`} first.`;

/**
 * Engagement close-out (RAV-119, terminal spec SR-6): archiving an engagement whose folder has files in it offers to
 * move them into the vault and delete the folder. Move and delete; Keep the folder (archive, folder left as it is); or
 * Cancel. An open terminal session of the engagement blocks the move until it's closed: the prompt lists them, named
 * as their terminal tabs are and idle or running, so you know which to close (design spec §4.9, RAV-238). `onDone` gets a message to
 * show once archived, when there is one: everything was stored but the folder couldn't be deleted.
 */
export function CloseOutDialog({
  engagement: e,
  plan: initial,
  onClose,
  onDone,
  onCloseAutoFocus,
}: {
  engagement: Engagement;
  plan: CloseOutPlan;
  onClose: () => void;
  onDone: (message: string | null) => void;
  /** Where focus goes when the prompt closes, as `Dialog`'s. */
  onCloseAutoFocus?: (e: Event) => void;
}) {
  const qc = useQueryClient();
  const plan = useQuery({
    queryKey: closeOutPlanKey(e.id),
    queryFn: () => api.engagementCloseOutPlan(e.id),
    initialData: initial,
    // Just read by Archive: no second read on open.
    staleTime: SESSION_POLL_MS,
    refetchInterval: (q) => ((q.state.data?.openSessions.length ?? 0) > 0 ? SESSION_POLL_MS : false),
  }).data;
  const folder = plan.folder;

  const archived = (saved: Engagement, message: string | null) => {
    void engagementSaved(qc, saved);
    void qc.invalidateQueries({ queryKey: engagementFolderKey(e.id) });
    void qc.invalidateQueries({ queryKey: storedFilesKey(e.id) });
    onDone(message);
  };
  const move = useMutation({
    mutationFn: () => api.engagementCloseOut(e.id),
    onSuccess: (r) => archived(r.engagement, r.folderError),
    // The prompt stays: the error says what failed, and the folder is as it was.
    onError: () => void qc.invalidateQueries({ queryKey: closeOutPlanKey(e.id) }),
  });
  const keep = useMutation({
    mutationFn: () => api.engagementSetStatus(e.id, "archived"),
    onSuccess: (saved) => archived(saved, null),
  });
  const busy = move.isPending || keep.isPending;
  const sessions = plan.openSessions;
  const blocked = sessions.length > 0 || (folder?.alreadyStored.length ?? 0) > 0;
  const error = move.error ?? keep.error;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={`Archive ${e.name}`}
      size="lg"
      {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => keep.mutate()}>
            Keep the folder
          </Button>
          <Button variant="danger" disabled={busy || blocked || !folder} onClick={() => move.mutate()}>
            {move.isPending ? "Moving…" : "Move and delete"}
          </Button>
        </>
      }
    >
      <div className="close-out">
        {folder ? (
          <>
            <p className="close-out__question">
              Move {files(folder.files)} ({formatSize(folder.bytes)}) into the vault and delete the folder?
            </p>
            <p className="close-out__path" title={folder.path}>
              {folder.display}
            </p>
            <p className="close-out__note">
              The files are stored encrypted in the vault, and you can export them again from Edit engagement. Keep the
              folder archives the engagement and leaves the folder as it is.
            </p>
            {folder.large && <p className="close-out__warning">{LARGE_NOTE}</p>}
            {folder.skipped.length > 0 && (
              <section aria-label="Won't be moved" className="close-out__group">
                <p className="close-out__warning">
                  {folder.skipped.length === 1 ? "This stays out of the vault" : `These ${folder.skipped.length} stay out of the vault`}, and
                  Move and delete deletes {folder.skipped.length === 1 ? "it" : "them"} with the folder:
                </p>
                <ul className="close-out__list">
                  {folder.skipped.map((s) => (
                    <li key={s.path} className="close-out__item">
                      <span className="close-out__item-path">{s.path}</span>
                      <span className="close-out__item-meta">
                        {s.reason === "tooLarge" ? `${formatSize(s.size)}, ${SKIP_REASON[s.reason]}` : SKIP_REASON[s.reason]}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {folder.alreadyStored.length > 0 && (
              <section aria-label="Already stored" className="close-out__group">
                <p className="close-out__warning">
                  Already stored in the vault from an earlier close-out, and Raven never replaces a stored file. Move{" "}
                  {folder.alreadyStored.length === 1 ? "it" : "them"} out of the folder first, or keep the folder:
                </p>
                <ul className="close-out__list">
                  {folder.alreadyStored.map((p) => (
                    <li key={p} className="close-out__item">
                      <span className="close-out__item-path">{p}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <p className="close-out__question">The engagement folder is empty now. Archive the engagement?</p>
        )}
        {sessions.length > 0 && (
          <div role="status" className="close-out__group">
            <p className="close-out__warning">
              {closeSessions(sessions.length)} {SESSIONS_NOTE}
            </p>
            {/* Its run times change every poll: only the sentence above is announced. */}
            <ul aria-label="Open sessions" aria-live="off" className="close-out__list">
              {sessions.map((s) => (
                <li key={s.id} className="close-out__item">
                  <span className="close-out__item-path" title={sessionTitle(s)}>
                    {sessionLabel(s)}
                  </span>
                  <span className="close-out__item-meta">{sessionState(s.runningSecs)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <p role="alert" className="close-out__error">
            {error.message}
          </p>
        )}
      </div>
    </Dialog>
  );
}
