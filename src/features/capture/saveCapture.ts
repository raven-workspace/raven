import type { QueryClient } from "@tanstack/react-query";
import { buildDraft, type CaptureDraft, type DraftInput } from "../../engines/capture";
import { api } from "../../lib/api";
import { reportError } from "../../lib/lockSignal";
import { storeChanged } from "../../lib/storeChange";
import { RavenError } from "../../types/errors";
import { entryChanged, EXTRACTION_ALSO, EXTRACTION_FAILED, type Filing, type StepFailure } from "../log/entryChange";
import type { Host } from "../../types/host";
import type { ExtractionSummary, LogContent, LogEntry, LogKind, NewAttachment } from "../../types/log";
import type { ResolvedInterpretation } from "../../engines/interpret/resolve";
import type { SourceLines } from "../../engines/interpret/types";
import { identityOf, interpretEntry, outputTicks, proveEntry, summarize, type IdentityProved, type Ticked } from "./extraction";
import { newHostScans } from "./resolve";


/** The user-edited final fields of a capture; the draft supplies `scan` and `unknownScopeIps`. */
export interface CaptureEdits {
  kind: LogKind;
  title: string;
  titleEdited: boolean;
  hostIds: string[];
  ranOn: string;
  observations: string;
  returnedNothing: boolean;
  private: boolean;
  content: LogContent;
  payloadId?: string;
  payloadValues?: Record<string, string>;
  /** Credentials the pasted note is made of (`user:pass` lines), added on save; each linked to its host when one is. */
  credentials?: CapturedCredential[];
}

/** A credential read from a capture paste, placed on the host the capture is linked to (null: none). */
export interface CapturedCredential {
  username: string;
  domain: string | null;
  secret: string;
  type: "password" | "hash";
  /** Windows local notation (`.\user`): local to its host. */
  local?: boolean;
  hostId: string | null;
}

/**
 * The pasted credentials as interpretation results, so they are filed, deduped, summarised and undone like any other.
 * Scoped as the Credentials form does (domain), so they dedupe against what was added there; `.\user` is local to
 * its host.
 */
export function pastedCredentials(list: CapturedCredential[]): ResolvedInterpretation["credentials"] {
  return list.map((c) => ({
    username: c.username,
    domain: c.domain,
    type: c.type,
    secret: c.type === "hash" ? c.secret.toLowerCase() : c.secret,
    hashType: c.type === "hash" ? "NTLM" : null,
    scope: c.local ? ("local" as const) : ("domain" as const),
    source: "paste",
    hostId: c.hostId,
  }));
}

export const IDENTITY_FAILED = "Saved the entry, but the host's identity didn't update. Paste the output again to retry.";

export interface SaveCaptureArgs {
  engagementId: string;
  draft: CaptureDraft;
  edits: CaptureEdits;
  image: NewAttachment | null;
  hosts: Host[];
  /** What `draft` was built from. With it, a scan of an IP that isn't a host yet makes that host. */
  draftInput?: DraftInput;
  /** Called for each host created before the entry, so a retry after a failure reuses it. */
  onHostCreated?: (host: Host) => void;
  /** Where the entry came from: the log entry tab (the default), or Capture filing a finished terminal command. */
  source?: "log-entry-tab" | "terminal";
  /** Capture only: the finished command's key, stored with the entry so the command is filed once. */
  captureKey?: string;
}

export interface SaveCaptureResult {
  entry: LogEntry;
  /** What the save filed from the output; null when nothing in it was parsed (no extraction is stored). */
  summary: ExtractionSummary | null;
  /** The output lines what it filed was read from (`SourceLines`); none when it filed nothing. */
  lines: SourceLines;
}

type Scan = NonNullable<CaptureDraft["scan"]>;

/**
 * Saves a capture: creates the hosts a scan of new IPs proves, then the entry. Then the store files what the output
 * proved (the nmap scans, the identity, and what the interpreters found: `proveEntry`) with its extraction, all or
 * nothing. The entry change (`entryChanged`) does the rest: the checklist sync, the Metasploit lock, the extraction's
 * summary, the store change, the save summary and the error reporting. A failure after the entry exists throws its
 * `EntryChangeError`; one before it reports the error and the hosts it made, and throws the store's error.
 */
export async function saveCapture(qc: QueryClient, args: SaveCaptureArgs): Promise<SaveCaptureResult> {
  const { engagementId, draft, edits, image, draftInput, onHostCreated, source = "log-entry-tab", captureKey } = args;
  const hostIds = [...edits.hostIds];
  const hosts = [...args.hosts];
  const createdHostIds: string[] = [];

  // First scan of a new box: an open port proves the host; the draft re-runs for it now that it exists.
  const scans: Scan[] = draft.scan ? [draft.scan] : [];
  const newIps = edits.kind === "command" && draftInput ? newHostScans(draft, draftInput).map((n) => n.ip) : [];
  let entry: LogEntry;
  try {
    for (const ip of newIps) {
      // A retry after a failure finds the host already made.
      let h = hosts.find((x) => x.ip === ip);
      if (!h) {
        h = await api.hostCreate(engagementId, { name: ip, ip });
        hosts.push(h);
        createdHostIds.push(h.id);
        onHostCreated?.(h);
      }
      if (!hostIds.includes(h.id)) hostIds.push(h.id);
      const ref = { id: h.id, name: h.name, ip: h.ip, column: h.boardColumn };
      const others = draftInput!.hosts.filter((x) => x.id !== h.id);
      const scan = buildDraft({ ...draftInput!, kind: "command", hosts: [...others, ref] }).scan;
      if (scan?.hostId === h.id) scans.push(scan);
    }
    entry = await api.logCreate(engagementId, {
      title: edits.title.trim(),
      titleEdited: edits.titleEdited,
      ranOn: edits.ranOn.trim() === "" ? null : edits.ranOn.trim(),
      hostIds,
      observations: edits.observations.trim() === "" ? null : edits.observations.trim(),
      returnedNothing: edits.returnedNothing,
      private: edits.private,
      content: edits.content,
      ...(edits.payloadId ? { payloadId: edits.payloadId, payloadValues: edits.payloadValues ?? null } : {}),
      attachment: image,
      // Stored with the entry, so a drain that finishes its interpreters after a reload knows them too.
      ...(captureKey ? { captureKey, ...(createdHostIds.length ? { createdHostIds } : {}) } : {}),
    });
  } catch (e) {
    // Nothing was saved but the hosts made for its new IPs. A `locked` rejection must reach the vault gate.
    reportError(e);
    if (createdHostIds.length) void storeChanged(qc, ...createdHostIds.map((id) => ({ entity: "host" as const, id, change: "created" as const })));
    throw e;
  }

  const linked = scans.filter((s) => hostIds.includes(s.hostId));
  return interpretSaved(qc, {
    engagementId, entry, hosts, createdHostIds, scans: linked, draftInput, credentials: edits.credentials, source,
  });
}

/** What `interpretSaved` needs: the saved entry, and what its save knew. */
interface InterpretArgs {
  engagementId: string;
  entry: LogEntry;
  hosts: Host[];
  /** Hosts this save made before the entry, so Undo removes them with what the output filed. */
  createdHostIds: string[];
  /** The scans the entry proves, one per linked host. */
  scans: Scan[];
  draftInput?: DraftInput;
  credentials?: CapturedCredential[];
  source: "log-entry-tab" | "terminal";
}

/**
 * The steps after the entry exists: the identity, the interpreters and the filing of what they proved, then the entry
 * change. When the interpreters find nothing to file, the store records that they finished all the same, so Capture
 * never runs them on this entry again (`extraction_file` records it when they file something). A failure before the
 * store records it marks the entry change `unfinished`, so Capture can keep the command and run them again (RAV-155),
 * but only when the store's rejection stopped them: any other throw (a parser's bug) would stop a second run too.
 */
async function interpretSaved(qc: QueryClient, args: InterpretArgs): Promise<SaveCaptureResult> {
  const { engagementId, entry, hosts, createdHostIds, scans, draftInput, credentials, source } = args;
  // Each step runs even when an earlier one failed; the first failure is reported first.
  const failures: StepFailure[] = [];
  // Whether only the store's rejections stopped the interpreters, so a retry could finish them.
  let retryable = true;
  let identity: IdentityProved | null = null;
  try {
    identity = await identityOf(entry, hosts);
  } catch (e) {
    if (!(e instanceof RavenError)) retryable = false;
    failures.push({ reason: e, message: IDENTITY_FAILED, also: "The host's identity didn't update either: paste the output again to retry." });
  }

  let filing: Filing | null = null;
  let interpreted = false;
  try {
    const r = interpretEntry(entry, hosts, draftInput?.domain ?? "", draftInput?.scope ?? []);
    if (credentials?.length) {
      r.parsers.push("paste");
      r.credentials.push(...pastedCredentials(credentials));
    }
    const proved = await proveEntry(engagementId, entry, r, { hosts, createdHostIds, scans, identity, domain: draftInput?.domain ?? "" });
    if (proved) {
      const filed = await api.extractionFile(engagementId, entry.id, proved.proofs);
      interpreted = true;
      // Filed and undoable: from here a failure costs only the summary's tick lines.
      const names = new Map(hosts.map((h) => [h.id, h.name || h.ip || ""]));
      for (const h of proved.proofs.newHosts) if (filed.hostIds[h.key]) names.set(filed.hostIds[h.key]!, h.ip);
      let ticked: Ticked = { ticks: [], lines: [], dcNames: new Set() };
      try {
        ticked = await outputTicks(engagementId, r, (p) => proved.hostOf(p, filed));
      } catch (e) {
        failures.push({ reason: e, message: EXTRACTION_FAILED, also: EXTRACTION_ALSO });
      }
      const hostName = (id: string | null | undefined) => names.get(id ?? "") ?? "";
      const summary = summarize({ r, plan: proved.plan, filed, identityHostId: identity?.hostId ?? null, hostName, ticked });
      filing = { summary, ticks: ticked.ticks, lines: proved.linesOf(filed) };
    } else if (failures.length === 0) {
      // Nothing to file. Not recording it costs only a second run that finds nothing again, so a failure here is no
      // failure of the save; a lock still reaches the vault gate.
      try {
        await api.logSetInterpreted(entry.id);
        interpreted = true;
      } catch (e) {
        reportError(e);
      }
    }
  } catch (e) {
    if (!(e instanceof RavenError)) retryable = false;
    failures.push({ reason: e, message: EXTRACTION_FAILED, also: EXTRACTION_ALSO });
  }

  const { summary } = await entryChanged({ qc, engagementId, change: { change: "saved", entry, filing, failures, source, unfinished: !interpreted && retryable } });
  return { entry, summary, lines: filing?.lines ?? [] };
}

/**
 * Finishes the save of a captured entry a reload cut off after the entry was saved but before its interpreters
 * finished (RAV-142, docs/specs/terminal.md §7): runs them on the saved entry and files what its output proves, once,
 * as the save would have. `draft` and `draftInput` are rebuilt from the command against today's hosts, so the hosts
 * the save made for new IPs exist now: each linked host's scan is its own section of the output, as at the save.
 * The entry keeps the ids of the hosts its save made (RAV-153), so they are filed as the save would have filed them
 * and Undo of the entry removes them; one deleted since is left out. Only those ids count: a host the save didn't
 * make is never one Undo removes.
 */
export function finishCapture(
  qc: QueryClient,
  args: { engagementId: string; entry: LogEntry; draft: CaptureDraft; draftInput: DraftInput; hosts: Host[] },
): Promise<SaveCaptureResult> {
  const { engagementId, entry, draft, draftInput, hosts } = args;
  const linked = entry.hostIds;
  const scans: Scan[] = draft.scan
    ? [draft.scan].filter((s) => linked.includes(s.hostId))
    : linked.flatMap((id) => {
        const others = draftInput.hosts.filter((h) => h.id === id || !linked.includes(h.id));
        const scan = buildDraft({ ...draftInput, kind: "command", hosts: others }).scan;
        return scan?.hostId === id ? [scan] : [];
      });
  const createdHostIds = (entry.createdHostIds ?? []).filter((id) => hosts.some((h) => h.id === id));
  return interpretSaved(qc, { engagementId, entry, hosts, createdHostIds, scans, draftInput, source: "terminal" });
}
