import { useQuery } from "@tanstack/react-query";
import { DownloadSimple } from "@phosphor-icons/react";
import { useId, useState } from "react";
import { api } from "../../../lib/api";
import { registerReads } from "../../../lib/storeChange";
import type { SkippedExport, StoredFile } from "../../../types/engagement";
import { Button, IconButton, fieldLabelClass } from "../../../ui/index";
import { formatSize } from "../format";
import "./StoredFiles.scss";

export const storedFilesKey = (engagementId: string) => ["engagement-files", engagementId] as const;

registerReads(["engagement-files"], ["engagementFile"]);

/** "Skipped loot/x (a folder above it is a symlink). Export it on its own to get it." */
export function skippedText(skipped: SkippedExport[]): string {
  const each = skipped.map((s) => `${s.path} (a folder above it is a ${s.blockedBy})`).join(", ");
  return `Skipped ${each}. Export ${skipped.length === 1 ? "it" : "each one"} on its own to get it.`;
}

export const STORED_NOTE = "Moved from the engagement folder when it was archived. Stored encrypted in the vault.";

/**
 * The files a close-out moved into the vault (RAV-119), in Edit engagement: each with its size, Export for one, and
 * Export all. Exports go into a folder the owner picks and never overwrite anything there. Renders nothing while the
 * engagement has none.
 */
export function StoredFiles({ engagementId }: { engagementId: string }) {
  const list = useQuery({ queryKey: storedFilesKey(engagementId), queryFn: () => api.engagementFilesList(engagementId) });
  const labelId = useId();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const files = list.data ?? [];

  const exportFiles = async (picked: StoredFile | null) => {
    setResult(null);
    try {
      const folder = await api.pickFolder(picked ? `Export ${picked.path}` : "Export all stored files");
      if (!folder) return;
      setBusy(true);
      const done = await api.engagementFilesExport(engagementId, picked ? [picked.id] : null, folder);
      const exported = `Exported ${done.written === 1 ? "1 file" : `${done.written} files`} to ${done.path}`;
      // As bsdtar does, a path that would go through a symlink (or a file) is skipped and named, and the rest are
      // exported. Each skipped one can still be exported on its own, straight into the picked folder.
      setResult(done.skipped.length === 0 ? { ok: true, text: exported } : { ok: false, text: `${exported}. ${skippedText(done.skipped)}` });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  if (list.isError) {
    return <p className="stored-files__error">Raven couldn't list the stored files: {list.error.message}</p>;
  }
  if (files.length === 0) return null;
  const total = files.reduce((n, f) => n + f.size, 0);

  return (
    <div role="group" aria-labelledby={labelId} className="stored-files">
      <div className="stored-files__head">
        <span id={labelId} className={fieldLabelClass}>
          Stored files
        </span>
        <span className="stored-files__total">
          {files.length === 1 ? "1 file" : `${files.length} files`}, {formatSize(total)}
        </span>
        <Button size="sm" disabled={busy} onClick={() => void exportFiles(null)}>
          Export all…
        </Button>
      </div>
      <p className="stored-files__note">{STORED_NOTE}</p>
      <ul className="stored-files__list">
        {files.map((f) => (
          <li key={f.id} className="stored-files__item">
            <span className="stored-files__path" title={f.path}>
              {f.path}
            </span>
            <span className="stored-files__meta">{f.kind === "symlink" ? `link to ${f.linkTarget ?? "?"}` : formatSize(f.size)}</span>
            <IconButton icon={DownloadSimple} label={`Export ${f.path}`} disabled={busy} onClick={() => void exportFiles(f)} />
          </li>
        ))}
      </ul>
      {result && (
        <p role={result.ok ? "status" : "alert"} className={result.ok ? "stored-files__note" : "stored-files__error"}>
          {result.text}
        </p>
      )}
    </div>
  );
}
