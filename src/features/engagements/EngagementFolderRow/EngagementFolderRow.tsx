import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../../lib/api";
import { currentOs } from "../../../lib/shortcuts";
import { Button, fieldLabelClass } from "../../../ui/index";
import { DISK_ENCRYPTION, useDiskEncryption } from "../../settings/queries";
import "./EngagementFolderRow.scss";

export const engagementFolderKey = (engagementId: string) => ["engagement-folder", engagementId] as const;

/** The note the row always carries (SR-6: the folder is outside Raven's encryption promise, and the UI says so). */
export const UNENCRYPTED_NOTE = "Unencrypted: files here aren't protected by the vault.";
export const PLANNED_NOTE = "Raven creates it when the engagement's first terminal opens.";
export const MISSING_NOTE = "It isn't on disk now. Raven makes it again when the engagement's next terminal opens.";

/**
 * The engagement folder, read-only, in engagement settings (RAV-108): its path, Reveal in Finder (the file manager on
 * Linux), and that it's unencrypted. Before the first session it shows where the folder will be; once it's gone from
 * disk (a close-out deletes it, RAV-119), it says so and offers no Reveal. When full-disk
 * encryption is off or can't be checked, it carries RAV-118's warning too.
 */
export function EngagementFolderRow({ engagementId }: { engagementId: string }) {
  const folder = useQuery({ queryKey: engagementFolderKey(engagementId), queryFn: () => api.engagementFolder(engagementId) });
  const disk = useDiskEncryption();
  const warning = disk ? DISK_ENCRYPTION[disk].warning : null;
  const [revealError, setRevealError] = useState<string | null>(null);
  const labelId = useId();
  const f = folder.data;

  const reveal = (path: string) => {
    setRevealError(null);
    api.revealInFinder(path).catch((e: unknown) => setRevealError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <div role="group" aria-labelledby={labelId} className="engagement-folder">
      <span id={labelId} className={fieldLabelClass}>
        Engagement folder
      </span>
      {folder.isError ? (
        <p className="engagement-folder__error">Raven couldn't find the engagement folder: {folder.error.message}</p>
      ) : (
        <div className="engagement-folder__line">
          <span className="engagement-folder__path" title={f?.path}>
            {f ? f.display : "…"}
          </span>
          {f && !f.planned && !f.missing && (
            <Button size="sm" onClick={() => reveal(f.path)}>
              {currentOs() === "mac" ? "Reveal in Finder" : "Reveal in file manager"}
            </Button>
          )}
        </div>
      )}
      {f?.planned && <p className="engagement-folder__note">{PLANNED_NOTE}</p>}
      {f?.missing && <p className="engagement-folder__note">{MISSING_NOTE}</p>}
      <p className="engagement-folder__note">{UNENCRYPTED_NOTE}</p>
      {warning && <p className="engagement-folder__warning">{warning}</p>}
      {revealError && <p role="alert" className="engagement-folder__error">{revealError}</p>}
    </div>
  );
}
