import { Channel, invoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { FieldManualSnapshot } from "../engines/fieldManual/merge";
import type { VaultFile } from "../types/fieldManual";
import type { BackupInfo } from "../types/backup";
import type { ConfirmInput, ScanPort, Service, ServiceInput } from "../types/service";
import type { GoalRef } from "../engines/checklist";
import type { ChecklistItem, ChecklistItemInput, EntryTicks } from "../types/checklist";
import type {
  Attachment,
  Extraction,
  ExtractionProofs,
  ExtractionRecord,
  ExtractionSummary,
  Filed,
  LogEntry,
  LogEntryInput,
  NewAttachment,
  OutputTick,
  Progress,
} from "../types/log";
import type {
  FailedAttempt,
  FailedAttemptInput,
  Finding,
  FindingFile,
  FindingFileInput,
  FindingInput,
  NvdRecord,
} from "../types/findings";
import type { CleanupInput, CleanupItem } from "../types/cleanup";
import type { HostIdentity, PrivescVector, ServiceVerdict, VectorInput, VectorStatus } from "../types/hostFacts";
import type { Note, RuledOut, RuledOutInput } from "../types/notes";
import type {
  AccessGrant,
  AccessGrantInput,
  CreatedCredential,
  Credential,
  CredAttempt,
  CredAttemptInput,
  TriedPair,
  TriedPairInput,
  CredentialInput,
  CrackStatus,
  DomainPair,
  Username,
  UsernameInput,
} from "../types/credentials";
import type { PayloadBuild } from "../types/payloadBuild";
import type { ExportInput, ExportResult, Report, ReportNode, ReportPatch, ReportSection, SectionInput } from "../types/report";
import type { Hop, HopInput, InterfaceDismissal, NatReaddress, Segment, Subnet, SubnetInput, Tunnel, TunnelInput } from "../types/network";
import type { Host, HostInput, BoardColumn } from "../types/host";
import type {
  CloseOutPlan,
  CloseOutResult,
  Engagement,
  EngagementFolder,
  EngagementInput,
  EngagementStatus,
  StoredFile,
  StoredFilesExport,
} from "../types/engagement";
import { RavenError } from "../types/errors";
import type { DiskEncryption, Settings, SettingsPatch } from "../types/settings";
import type { AttachedSession, CapturedCommand, ExitEvent, FinishedEvent, SessionInfo, SessionSnapshot, TerminalOutput } from "../types/terminal";
import type { UnlockResult, VaultStatus } from "../types/vault";

/** Calls a Tauri command; any rejection becomes a `RavenError`. */
async function call<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  try {
    return await (options ? invoke<T>(cmd, args, options) : invoke<T>(cmd, args));
  } catch (raw) {
    throw RavenError.from(raw);
  }
}

/** `obsidian://open` for a vault file: the vault is named by the last part of its folder, the file has no `.md`. */
export function obsidianUrl(vaultPath: string, file: string): string {
  const vault = vaultPath.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file.replace(/\.md$/, ""))}`;
}

/** The `raven-session` header that names the session a `terminal_write` body is for (src-tauri/src/terminal/ipc.rs). */
export const SESSION_HEADER = "raven-session";

/** A binary Tauri Channel that hands each batch of a session's output to `onOutput` as bytes. */
function outputChannel(onOutput: TerminalOutput): Channel<ArrayBuffer> {
  return new Channel<ArrayBuffer>((message) => onOutput(new Uint8Array(message)));
}

/** One function per Tauri command. Args are camelCase, as Tauri expects. */
export const api = {
  vaultStatus: () => call<VaultStatus>("vault_status"),
  vaultCreate: (password: string) => call<null>("vault_create", { password }),
  vaultUnlock: (password: string) => call<UnlockResult>("vault_unlock", { password }),
  vaultLock: () => call<null>("vault_lock"),
  /** Lock and clear: locks as `vaultLock` does, and wipes every terminal session's scrollback. */
  vaultLockAndClear: () => call<null>("vault_lock_and_clear"),

  settingsGet: () => call<Settings>("settings_get"),
  settingsUpdate: (patch: SettingsPatch) => call<Settings>("settings_update", { patch }),
  /** tun0's IPv4 address, or null with no tun0 (src-tauri/src/tun0.rs). */
  tun0Address: () => call<string | null>("tun0_address"),
  /** Whether full-disk encryption is on, for Settings' warning (RAV-118). */
  diskEncryption: () => call<DiskEncryption>("disk_encryption"),
  /** THIRD_PARTY_NOTICES from the app bundle, for Settings › About. */
  thirdPartyNotices: () => call<string>("third_party_notices"),
  /** NIST NVD lookup, the one network call (runs in Rust; the key never reaches the webview).
   *  Rejects with `no_key`, `offline`, `nvd_busy`, `key_rejected`, `not_found` or `validation`. */
  nvdLookup: (cveId: string) => call<NvdRecord>("nvd_lookup", { cveId }),

  backupNow: () => call<BackupInfo>("backup_now"),
  backupsList: () => call<BackupInfo[]>("backups_list"),
  /** Reads the vault's Toolkit, playbooks and cards. Read-only; a missing folder is `not_found`. */
  fieldManualScan: (path: string) => call<VaultFile[]>("field_manual_scan", { path }),
  /** Newest modified time (ms) among the files a scan reads, or null when there are none. */
  fieldManualLatestMtime: (path: string) => call<number | null>("field_manual_latest_mtime", { path }),
  /** Replaces the stored snapshot of the last import. */
  fieldManualSave: (snapshot: FieldManualSnapshot) => call<null>("field_manual_save", { snapshot }),
  /** Opens a Field-Manual file in Obsidian; the opener plugin allows only `obsidian://` URLs. */
  openObsidian: async (file: string): Promise<void> => {
    const settings = await call<Settings>("settings_get");
    try {
      await openUrl(obsidianUrl(settings.fieldManualPath, file));
    } catch (raw) {
      throw RavenError.from(raw);
    }
  },
  fieldManualLoad: () => call<FieldManualSnapshot | null>("field_manual_load"),
  /** Restores a backup. The vault is left locked afterwards. */
  backupRestore: (file: string) => call<null>("backup_restore", { file }),
  /** Restores a backup while locked (the database is damaged). The vault stays locked. */
  backupRestoreLocked: (file: string, password: string) =>
    call<null>("backup_restore_locked", { file, password }),

  engagementsList: () => call<Engagement[]>("engagements_list"),
  engagementGet: (id: string) => call<Engagement>("engagement_get", { id }),
  engagementCreate: (input: EngagementInput) => call<Engagement>("engagement_create", { input }),
  engagementUpdate: (id: string, input: EngagementInput) =>
    call<Engagement>("engagement_update", { id, input }),
  engagementSetStatus: (id: string, status: EngagementStatus) =>
    call<Engagement>("engagement_set_status", { id, status }),
  engagementSetMsfHost: (engagementId: string, hostId: string | null) =>
    call<Engagement>("engagement_set_msf_host", { engagementId, hostId }),
  engagementSetTimeboxPaused: (id: string, paused: boolean) =>
    call<Engagement>("engagement_set_timebox_paused", { id, paused }),
  /** Where the engagement folder is, or will be before the first session (RAV-108). Reads only. */
  engagementFolder: (id: string) => call<EngagementFolder>("engagement_folder", { id }),
  /** What archiving the engagement offers (RAV-119): its engagement folder's files, and its open sessions. Reads only. */
  engagementCloseOutPlan: (id: string) => call<CloseOutPlan>("engagement_close_out_plan", { id }),
  /** Move and delete: the folder's files into the vault, verified, the engagement archived, then the folder deleted. */
  engagementCloseOut: (id: string) => call<CloseOutResult>("engagement_close_out", { id }),
  engagementFilesList: (engagementId: string) => call<StoredFile[]>("engagement_files_list", { engagementId }),
  /** Writes stored files into `folder`: those in `ids`, or all of them for null. Never overwrites. */
  engagementFilesExport: (engagementId: string, ids: string[] | null, folder: string) =>
    call<StoredFilesExport>("engagement_files_export", { engagementId, ids, folder }),
  /** Turns Capture (terminal spec §7) on or off for the engagement. */
  engagementSetCapture: (id: string, on: boolean) => call<Engagement>("engagement_set_capture", { id, on }),
  engagementSetClearTerminalOnLock: (id: string, on: boolean) => call<Engagement>("engagement_set_clear_terminal_on_lock", { id, on }),
  engagementDelete: (id: string) => call<null>("engagement_delete", { id }),

  hostsList: (engagementId: string) => call<Host[]>("hosts_list", { engagementId }),
  hostCreate: (engagementId: string, input: HostInput) =>
    call<Host>("host_create", { engagementId, input }),
  hostUpdate: (id: string, input: HostInput) => call<Host>("host_update", { id, input }),
  hostMove: (id: string, column: BoardColumn) => call<Host>("host_move", { id, column }),
  hostSyncBoard: (hostId: string, derived: BoardColumn) =>
    call<Host>("host_sync_board", { hostId, derived }),
  /** Sets a host's own network segment; null clears it, so the host follows its subnet. */
  hostSetSegment: (hostId: string, segment: Segment | null) => call<Host>("host_set_segment", { hostId, segment }),
  /** Dismisses the segment suggested for a host: none of its own, and none suggested, until one is set by hand. */
  hostDismissSegment: (hostId: string) => call<Host>("host_dismiss_segment", { hostId }),
  /** Sets the public address a host is published on; null or blank clears it. */
  hostSetPublishedIp: (hostId: string, publishedIp: string | null) =>
    call<Host>("host_set_published_ip", { hostId, publishedIp }),
  hostDelete: (id: string) => call<null>("host_delete", { id }),

  servicesList: (hostId: string) => call<Service[]>("services_list", { hostId }),
  servicesListEngagement: (engagementId: string) =>
    call<Service[]>("services_list_engagement", { engagementId }),
  servicesUpsertScan: (hostId: string, ports: ScanPort[]) =>
    call<Service[]>("services_upsert_scan", { hostId, ports }),
  serviceCreate: (hostId: string, input: ServiceInput) =>
    call<Service>("service_create", { hostId, input }),
  serviceUpdate: (id: string, input: ServiceInput) => call<Service>("service_update", { id, input }),
  serviceConfirm: (id: string, input: ConfirmInput) =>
    call<Service>("service_confirm", { id, input }),
  serviceUnconfirm: (id: string) => call<Service>("service_unconfirm", { id }),
  serviceDelete: (id: string) => call<null>("service_delete", { id }),
  /** `dead_end` needs a non-empty `reason` and adds a linked ruled-out item; leaving it (for `exploited` too) removes that item. */
  serviceSetVerdict: (id: string, verdict: ServiceVerdict | null, reason?: string) =>
    call<Service>("service_set_verdict", { id, verdict, reason: reason ?? null }),
  hostIdentityGet: (hostId: string) => call<HostIdentity | null>("host_identity_get", { hostId }),
  /** `updatedAt` is stamped by the backend; the 0 sent here is ignored. */
  hostIdentitySet: (input: Omit<HostIdentity, "updatedAt">) =>
    call<HostIdentity>("host_identity_set", { input: { ...input, updatedAt: 0 } }),
  vectorsList: (hostId: string) => call<PrivescVector[]>("vectors_list", { hostId }),
  /**
   * An `auto` upsert never changes a vector the user set by hand. It rejects `status: "ruled_out"`: rule a vector out
   * with `vectorSetStatus`, which needs a reason and adds the linked ruled-out item. A manual upsert over a ruled-out
   * vector reopens it and removes that item. Deleting a vector (or a service) removes its linked item too.
   * `vectorSetStatus` to `exploited` needs no reason; like any status change it removes a linked ruled-out item.
   */
  vectorUpsert: (hostId: string, input: VectorInput) => call<PrivescVector>("vector_upsert", { hostId, input }),
  vectorSetStatus: (id: string, status: VectorStatus, reason?: string) =>
    call<PrivescVector>("vector_set_status", { id, status, reason: reason ?? null }),
  vectorDelete: (id: string) => call<null>("vector_delete", { id }),

  logList: (engagementId: string) => call<LogEntry[]>("log_list", { engagementId }),
  logCreate: (engagementId: string, input: LogEntryInput) =>
    call<LogEntry>("log_create", { engagementId, input }),
  logUpdate: (id: string, input: LogEntryInput) => call<LogEntry>("log_update", { id, input }),
  /** The entry Capture filed from the finished command keyed `key` (`CapturedCommand.key`), or null. */
  logByCaptureKey: (key: string) => call<LogEntry | null>("log_by_capture_key", { key }),
  /** Records that the entry's interpreters finished having found nothing to file (`extractionFile` records the rest). */
  logSetInterpreted: (id: string) => call<null>("log_set_interpreted", { id }),
  /** Whether the entry's interpreters finished: false only when a reload cut them off after the entry was saved. */
  logInterpreted: (id: string) => call<boolean>("log_interpreted", { id }),
  logDelete: (id: string) => call<null>("log_delete", { id }),
  /** Retake (design spec §2.3): a flag entry's screenshot becomes `attachment`, keeping a stored picture's id. */
  logFlagSetImage: (id: string, attachment: NewAttachment) => call<LogEntry>("log_flag_set_image", { id, attachment }),
  checklistList: (engagementId: string) => call<ChecklistItem[]>("checklist_list", { engagementId }),
  checklistPut: (engagementId: string, items: ChecklistItemInput[]) =>
    call<ChecklistItem[]>("checklist_put", { engagementId, items }),
  /** The domain admin cover as conditional writes: a status set by hand is never overwritten. */
  checklistApplyCover: (engagementId: string, cover: GoalRef[], revert: GoalRef[]) =>
    call<ChecklistItem[]>("checklist_apply_cover", { engagementId, cover, revert }),
  /** Ticks driven by the host's own data (identified ports, OS) as conditional writes. */
  checklistApplyFacts: (engagementId: string, done: GoalRef[], revert: GoalRef[]) =>
    call<ChecklistItem[]>("checklist_apply_facts", { engagementId, done, revert }),
  /** Log entries' ticks as one conditional write: the store re-derives each entry's ticks on its rows as they are now. */
  checklistApplyEntryTicks: (engagementId: string, entries: EntryTicks[]) =>
    call<ChecklistItem[]>("checklist_apply_entry_ticks", { engagementId, entries }),
  notesGet: (engagementId: string, hostId: string | null) =>
    call<Note>("notes_get", { engagementId, hostId }),
  notesList: (engagementId: string) => call<Note[]>("notes_list", { engagementId }),
  noteSave: (engagementId: string, hostId: string | null, body: string, isPrivate: boolean) =>
    call<Note>("note_save", { engagementId, hostId, body, private: isPrivate }),
  ruledOutList: (engagementId: string) => call<RuledOut[]>("ruled_out_list", { engagementId }),
  ruledOutCreate: (input: RuledOutInput) => call<RuledOut>("ruled_out_create", { input }),
  ruledOutDelete: (id: string) => call<null>("ruled_out_delete", { id }),
  tunnelsList: (engagementId: string) => call<Tunnel[]>("tunnels_list", { engagementId }),
  tunnelCreate: (engagementId: string, input: TunnelInput) =>
    call<Tunnel>("tunnel_create", { engagementId, input }),
  tunnelUpdate: (id: string, input: TunnelInput) => call<Tunnel>("tunnel_update", { id, input }),
  tunnelDelete: (id: string) => call<null>("tunnel_delete", { id }),
  interfaceDismissalsList: (engagementId: string) =>
    call<InterfaceDismissal[]>("interface_dismissals_list", { engagementId }),
  interfaceDismiss: (engagementId: string, hostId: string, subnet: string) =>
    call<null>("interface_dismiss", { engagementId, hostId, subnet }),
  subnetsList: (engagementId: string) => call<Subnet[]>("subnets_list", { engagementId }),
  /** Sets a subnet's segment and name (a name ends a dismissed name suggestion); with neither, its row goes and null
   *  comes back, unless it keeps a dismissed name suggestion. */
  subnetSet: (engagementId: string, cidr: string, input: SubnetInput) =>
    call<Subnet | null>("subnet_set", { engagementId, cidr, input }),
  /** Dismisses the name suggested for a subnet from AD sites and subnets; its segment and name stay as they are. */
  subnetDismissName: (engagementId: string, cidr: string) => call<Subnet>("subnet_dismiss_name", { engagementId, cidr }),
  /** Accepts a NAT suggestion as one change: the subnet in the DMZ under its name, each host at its private address
   *  with the public one as its published address. */
  natAccept: (engagementId: string, cidr: string, name: string | null, hosts: NatReaddress[]) =>
    call<Subnet | null>("nat_accept", { engagementId, cidr, name, hosts }),
  hopsList: (engagementId: string) => call<Hop[]>("hops_list", { engagementId }),
  hopCreate: (engagementId: string, input: HopInput) =>
    call<Hop>("hop_create", { engagementId, input }),
  hopUpdate: (id: string, input: HopInput) => call<Hop>("hop_update", { id, input }),
  hopDelete: (id: string) => call<null>("hop_delete", { id }),
  hostMarkAccessReviewed: (hostId: string) => call<Host>("host_mark_access_reviewed", { hostId }),
  credentialsList: (engagementId: string) => call<Credential[]>("credentials_list", { engagementId }),
  /** Creates a credential, or returns the stored one that is the same credential with `existed` set. */
  credentialCreate: (engagementId: string, input: CredentialInput) =>
    call<CreatedCredential>("credential_create", { engagementId, input }),
  /** For each pair of domain spellings, whether the store counts them as the same domain in the engagement. */
  sameDomains: (engagementId: string, pairs: DomainPair[]) => call<boolean[]>("same_domains", { engagementId, pairs }),
  credentialUpdate: (id: string, input: CredentialInput) =>
    call<Credential>("credential_update", { id, input }),
  credentialDelete: (id: string) => call<null>("credential_delete", { id }),
  credentialCrack: (hashId: string, plaintext: string) =>
    call<Credential>("credential_crack", { hashId, plaintext }),
  credentialSetCrackStatus: (id: string, status: CrackStatus) =>
    call<Credential>("credential_set_crack_status", { id, status }),
  credentialConvertToAccess: (credId: string, grant: AccessGrantInput) =>
    call<Username>("credential_convert_to_access", { credId, grant }),
  usernamesList: (engagementId: string) => call<Username[]>("usernames_list", { engagementId }),
  usernameCreate: (engagementId: string, input: UsernameInput) =>
    call<Username>("username_create", { engagementId, input }),
  usernameDelete: (id: string) => call<null>("username_delete", { id }),
  credAttemptsList: (engagementId: string) => call<CredAttempt[]>("cred_attempts_list", { engagementId }),
  credAttemptsUpsert: (engagementId: string, inputs: CredAttemptInput[]) =>
    call<CredAttempt[]>("cred_attempts_upsert", { engagementId, inputs }),
  credAttemptDelete: (id: string) => call<null>("cred_attempt_delete", { id }),
  payloadBuildsList: (engagementId: string) => call<PayloadBuild[]>("payload_builds_list", { engagementId }),
  payloadBuildRecord: (input: PayloadBuild) => call<PayloadBuild>("payload_build_record", { input }),
  reportGetOrCreate: (engagementId: string) => call<Report>("report_get_or_create", { engagementId }),
  reportUpdate: (id: string, patch: ReportPatch) => call<Report>("report_update", { id, patch }),
  /** Writes the report's PDF and `.7z` into `input.folder` (docs/adr/0002) and records the export. */
  reportExport: (reportId: string, input: ExportInput) => call<ExportResult>("report_export", { reportId, input }),
  /** The macOS folder picker; null when the owner cancels. */
  pickFolder: async (title: string, defaultPath?: string): Promise<string | null> => {
    try {
      const picked = await openDialog({ directory: true, multiple: false, title, ...(defaultPath ? { defaultPath } : {}) });
      return typeof picked === "string" ? picked : null;
    } catch (raw) {
      throw RavenError.from(raw);
    }
  },
  /** Shows a file in Finder, selected. */
  revealInFinder: async (path: string): Promise<void> => {
    try {
      await revealItemInDir(path);
    } catch (raw) {
      throw RavenError.from(raw);
    }
  },
  reportSectionsList: (reportId: string) => call<ReportSection[]>("report_sections_list", { reportId }),
  reportSectionUpsert: (reportId: string, input: SectionInput) => call<ReportSection>("report_section_upsert", { reportId, input }),
  reportSectionSave: (id: string, doc: ReportNode, meta: Record<string, unknown>) =>
    call<ReportSection>("report_section_save", { id, doc, meta }),
  reportSectionsReorder: (reportId: string, ids: string[]) => call<null>("report_sections_reorder", { reportId, ids }),
  /** Writes several of the report's sections, and deletes one of its pages, all or nothing (Move to appendix). */
  reportSectionsSave: (reportId: string, writes: { id: string; doc: ReportNode; meta: Record<string, unknown> }[], deletePage: string | null = null) =>
    call<ReportSection[]>("report_sections_save", { reportId, writes, delete: deletePage }),
  /** Owner-written pages only (kind `page`); any other section is refused. */
  reportSectionDelete: (reportId: string, id: string) => call<null>("report_section_delete", { reportId, id }),
  triedPairsList: (engagementId: string) => call<TriedPair[]>("tried_pairs_list", { engagementId }),
  triedPairsUpsert: (engagementId: string, inputs: TriedPairInput[]) =>
    call<TriedPair[]>("tried_pairs_upsert", { engagementId, inputs }),
  triedPairDelete: (id: string) => call<null>("tried_pair_delete", { id }),
  triedPairPromote: (engagementId: string, username: string, domain: string | null, secret: string) =>
    call<number>("tried_pair_promote", { engagementId, username, domain, secret }),
  extractionSave: (logEntryId: string, engagementId: string, summary: ExtractionSummary, record: ExtractionRecord) =>
    call<Extraction>("extraction_save", { logEntryId, engagementId, summary, record }),
  /** Files what a saved entry's output proved and stores its extraction, all or nothing. */
  extractionFile: (engagementId: string, logEntryId: string, proofs: ExtractionProofs) =>
    call<Filed>("extraction_file", { engagementId, logEntryId, proofs }),
  /** The filed extraction's summary and output ticks, once the save's checklist and board follow-ups ran. */
  extractionFinish: (logEntryId: string, summary: ExtractionSummary, outputTicks: OutputTick[]) =>
    call<Extraction>("extraction_finish", { logEntryId, summary, outputTicks }),
  extractionGet: (logEntryId: string) => call<Extraction | null>("extraction_get", { logEntryId }),
  extractionsList: (engagementId: string) => call<Extraction[]>("extractions_list", { engagementId }),
  extractionUndo: (logEntryId: string) => call<Extraction>("extraction_undo", { logEntryId }),
  credAttemptsRekey: (usernameId: string, secretCredIds: string[], credId: string, hostId?: string | null) =>
    call<CredAttempt[]>("cred_attempts_rekey", { usernameId, secretCredIds, credId, hostId: hostId ?? null }),
  accessGrantsList: (engagementId: string) => call<AccessGrant[]>("access_grants_list", { engagementId }),
  accessGrantCreate: (engagementId: string, input: AccessGrantInput) =>
    call<AccessGrant>("access_grant_create", { engagementId, input }),
  accessGrantDelete: (id: string) => call<null>("access_grant_delete", { id }),
  findingsList: (engagementId: string) => call<Finding[]>("findings_list", { engagementId }),
  findingCreate: (engagementId: string, input: FindingInput) =>
    call<Finding>("finding_create", { engagementId, input }),
  findingUpdate: (id: string, input: FindingInput) => call<Finding>("finding_update", { id, input }),
  findingDelete: (id: string) => call<null>("finding_delete", { id }),
  findingFilesList: (findingId: string) => call<FindingFile[]>("finding_files_list", { findingId }),
  findingFileCreate: (findingId: string, input: FindingFileInput) =>
    call<FindingFile>("finding_file_create", { findingId, input }),
  findingFileUpdate: (id: string, input: FindingFileInput) =>
    call<FindingFile>("finding_file_update", { id, input }),
  findingFileDelete: (id: string) => call<null>("finding_file_delete", { id }),
  failedAttemptsList: (engagementId: string) =>
    call<FailedAttempt[]>("failed_attempts_list", { engagementId }),
  failedAttemptCreate: (engagementId: string, input: FailedAttemptInput) =>
    call<FailedAttempt>("failed_attempt_create", { engagementId, input }),
  failedAttemptUpdate: (id: string, input: FailedAttemptInput) =>
    call<FailedAttempt>("failed_attempt_update", { id, input }),
  failedAttemptDelete: (id: string) => call<null>("failed_attempt_delete", { id }),
  attachmentGet: (id: string) => call<Attachment>("attachment_get", { id }),
  cleanupList: (engagementId: string) => call<CleanupItem[]>("cleanup_list", { engagementId }),
  cleanupCreate: (engagementId: string, input: CleanupInput) =>
    call<CleanupItem>("cleanup_create", { engagementId, input }),
  cleanupUpdate: (id: string, input: CleanupInput) => call<CleanupItem>("cleanup_update", { id, input }),
  cleanupSetRemoved: (id: string, removed: boolean) =>
    call<CleanupItem>("cleanup_set_removed", { id, removed }),
  cleanupDismiss: (engagementId: string, suggestionKey: string) =>
    call<null>("cleanup_dismiss", { engagementId, suggestionKey }),
  cleanupDelete: (id: string) => call<null>("cleanup_delete", { id }),
  cleanupCounts: () => call<Record<string, number>>("cleanup_counts"),
  engagementsProgress: () => call<Record<string, Progress>>("engagements_progress"),

  // The terminal (docs/specs/terminal.md §5): sessions live in Rust; the webview only draws them and types into them.
  /** Open a session in the engagement, pinned to `hostId` (the Target) or to the engagement alone. */
  terminalSpawn: (engagementId: string, hostId: string | null, cols: number, rows: number, onOutput: TerminalOutput) =>
    call<SessionInfo>("terminal_spawn", { engagementId, hostId, cols, rows, onOutput: outputChannel(onOutput) }),
  /** The engagement's open sessions, oldest first. */
  terminalList: (engagementId: string) => call<SessionInfo[]>("terminal_list", { engagementId }),
  /** Send a session's output to `onOutput` from now on, starting with a redraw of everything Rust holds. */
  terminalAttach: (sessionId: string, onOutput: TerminalOutput) =>
    call<AttachedSession>("terminal_attach", { sessionId, onOutput: outputChannel(onOutput) }),
  /** Type bytes into a session: the body is the raw bytes, the header names the session. */
  terminalWrite: (sessionId: string, bytes: Uint8Array) =>
    call<null>("terminal_write", bytes, { headers: { [SESSION_HEADER]: sessionId } }),
  terminalResize: (sessionId: string, cols: number, rows: number) =>
    call<null>("terminal_resize", { sessionId, cols, rows }),
  /** End a session: its shell is hung up and its state dropped. */
  terminalClose: (sessionId: string) => call<null>("terminal_close", { sessionId }),
  /** The finished commands waiting for Capture (§7), oldest first. Listing removes nothing; fails while the vault is
   *  locked, and they keep waiting. */
  terminalFinishedPending: () => call<CapturedCommand[]>("terminal_finished_pending"),
  /** Takes finished commands out of Capture's queue, once each is filed or deliberately skipped. */
  terminalFinishedAck: (ids: number[]) => call<null>("terminal_finished_ack", { ids }),
  /** Keeps what Capture remembers of a session's shell variables with the session in Rust, never the vault (RAV-377). */
  terminalVariablesSet: (sessionId: string, variables: string) => call<null>("terminal_variables_set", { sessionId, variables }),
  /** What `terminalVariablesSet` kept for the session, for a reloaded webview; fails while the vault is locked. */
  terminalVariablesGet: (sessionId: string) => call<string>("terminal_variables_get", { sessionId }),
  /** A redraw of the session's screen and scrollback, and its size, without attaching: the pane attached, if any, keeps
   *  its output. Null when the session has no screen (a wipe dropped it and no fresh one could be built yet); after a
   *  wipe that built one, the redraw is blank. Fails while the vault is locked. */
  terminalSnapshot: (sessionId: string) => call<SessionSnapshot | null>("terminal_snapshot", { sessionId }),
  /** The session's active screen as libghostty-vt holds it, one string per row. Debug builds only: the developer
   *  setting that compares it with xterm.js's (`src/engines/terminal/emulatorCompare.ts`, RAV-72) reads it. */
  terminalScreenRows: (sessionId: string) => call<string[]>("terminal_screen_rows", { sessionId }),
  /** Calls `onFinished` each time a command finishes and waits to be taken. Resolves to the unsubscribe. */
  onTerminalFinished: async (onFinished: (event: FinishedEvent) => void): Promise<() => void> =>
    listen<FinishedEvent>("terminal-finished", (e) => onFinished(e.payload)),
  /** Calls `onExit` each time a session's shell exits by itself (the session is gone by then). Resolves to the
   *  unsubscribe. A session closed with `terminalClose` sends none. */
  onTerminalExit: async (onExit: (event: ExitEvent) => void): Promise<() => void> =>
    listen<ExitEvent>("terminal-exit", (e) => onExit(e.payload)),
};

export type Api = typeof api;
