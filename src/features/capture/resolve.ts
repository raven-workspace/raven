import { buildDraft, credentialsInPaste, type PastedCredential, detectKind, findFlagInPaste, flagTitle, noteTitle, proofShotFlag, screenshotFileName, type CaptureDraft, type DraftInput, OPEN_STATES } from "../../engines/capture";
import type { LibraryCommand } from "../../engines/library/types";
import { OS_LABELS } from "../hosts/columns";
import { KIND_LABELS } from "../log/kindLabels";
import { BOARD_COLUMNS, type Host, type HostOs } from "../../types/host";
import type { FlagKind, LogContent, LogEntry, LogKind } from "../../types/log";
import { shortHostName } from "../../lib/hostName";
import type { CaptureEdits } from "./saveCapture";
import type { LogEntryDraft } from "./useLogEntryStore";

export const KINDS: { kind: LogKind; label: string }[] = [
  { kind: "command", label: "Command" },
  { kind: "screenshot", label: "Screenshot" },
  { kind: "http", label: "HTTP" },
  { kind: "note", label: KIND_LABELS.note },
  { kind: "flag", label: "Flag" },
];

/** Flags default to `proof` once the host is at Privilege escalation or later. */
export function defaultFlagKind(host: Host | null): FlagKind {
  return host && BOARD_COLUMNS.indexOf(host.boardColumn) >= BOARD_COLUMNS.indexOf("privilege-escalation") ? "proof" : "local";
}

export interface LogEntryContext {
  hosts: Host[];
  scope: string[];
  domain: string;
  machines: string[];
  lastRanOn: string | null;
  /** The command library: it names a command and tells a command from a note. */
  library: LibraryCommand[];
  /** Host preselected because capture was opened from its view. */
  presetHostId: string | null;
  /** The engagement's log: a screenshot right after a flag is named for it, and no two screenshots share a name. */
  log?: readonly LogEntry[];
  now?: number;
}

export interface Resolved {
  draft: CaptureDraft;
  /** What `draft` was built from; saving re-runs it once new hosts exist. */
  draftInput: DraftInput;
  edits: CaptureEdits;
  /** Title Raven would use; the placeholder when the user clears the field. */
  autoTitle: string;
  /** What the title field shows: the user's text once edited, else the suggestion. */
  titleInput: string;
  /** The host the flag, screenshot name and title refer to: the first linked one. */
  selectedHost: Host | null;
  servicesLine: string | null;
  flagKind: FlagKind;
  /** A note made only of `user:pass` lines: the credentials it offers (added on save unless kept as a note). */
  credentials: PastedCredential[];
  /** What saving adds from `credentials`, before it happens; null when nothing is offered or it is kept as a note. */
  credentialsLine: string | null;
  canSave: boolean;
}

/** Turns the log entry form's input plus the engine's suggestions into the fields that will be saved. */
export function resolveLogEntry(input: LogEntryDraft, ctx: LogEntryContext): Resolved {
  const { hosts } = ctx;
  const kind = input.kind ?? detectKind(input.text, input.image !== null, ctx.library);
  const draftInput: DraftInput = {
    text: kind === "screenshot" ? input.caption : input.text,
    image: input.image ? { mime: input.image.mime } : null,
    kind,
    hosts: hosts.map((h) => ({ id: h.id, name: h.name, ip: h.ip, column: h.boardColumn })),
    scope: ctx.scope,
    domain: ctx.domain,
    machines: ctx.machines,
    lastRanOn: ctx.lastRanOn,
    library: ctx.library,
  };
  const draft = buildDraft(draftInput);

  const known = new Set(hosts.map((h) => h.id));
  const preset = ctx.presetHostId && known.has(ctx.presetHostId) ? [ctx.presetHostId] : [];
  const hostIds = (input.hostIds ?? (draft.hostIds.length ? draft.hostIds : preset)).filter((id) => known.has(id));
  const selectedHost = hosts.find((h) => h.id === hostIds[0]) ?? null;
  // A pasted proof block names its file; that beats the guess from the host's board column.
  const found = kind === "flag" ? findFlagInPaste(input.text) : null;
  const flagKind = input.flagKind ?? found?.flagKind ?? defaultFlagKind(selectedHost);

  let content: LogContent = draft.content;
  let autoTitle = draft.title;
  if (content.kind === "flag") {
    content = { ...content, flagKind, value: found?.value ?? input.text.trim(), proof: found ? input.text.trim() : null };
    autoTitle = flagTitle(flagKind);
  } else if (content.kind === "screenshot") {
    const fileName = screenshotFileName({
      ip: selectedHost?.ip ?? null,
      hostName: selectedHost?.name ?? null,
      column: selectedHost?.boardColumn ?? null,
      caption: input.caption,
      mime: input.image?.mime ?? "image/png",
      flag: proofShotFlag(ctx.log ?? [], selectedHost?.id ?? null, ctx.now ?? Date.now()),
      taken: new Set((ctx.log ?? []).flatMap((e) => (e.content.kind === "screenshot" ? [e.content.fileName] : []))),
    });
    content = { ...content, caption: input.caption.trim(), fileName };
    autoTitle = noteTitle(input.caption) || "Screenshot";
  }

  // A note of `user:pass` lines offers its credentials, linked to the capture's host.
  const hostNames = hosts.flatMap((h) => [h.name, shortHostName(h.name), h.ip ?? ""]);
  const credentials = kind === "note" ? credentialsInPaste(input.text, ctx.library, hostNames) : [];
  // A local account (`.\user`) needs its host: with none linked it is not added.
  const adding = input.asNote ? [] : credentials.filter((c) => !c.local || selectedHost);
  const account = (c: PastedCredential) => (c.local ? `.\\${c.username}` : c.domain ? `${c.domain}\\${c.username}` : c.username);
  let credentialsLine: string | null = null;
  if (adding.length) {
    autoTitle = `${adding.length === 1 ? "Credential" : "Credentials"} for ${adding.map(account).join(", ")}`.slice(0, 120);
    const n = adding.length === 1 ? "1 credential" : `${adding.length} credentials`;
    credentialsLine = `Adds ${n}${selectedHost ? ` for ${selectedHost.name}` : ""}: ${adding.map(account).join(", ")}.`;
  }

  const userTitle = input.titleEdited && input.title.trim() !== "";
  const scan = draft.scan;
  const scanHost = scan && hostIds.includes(scan.hostId) ? hosts.find((h) => h.id === scan.hostId) : undefined;
  const ports = (list: { port: number }[]) => list.map((p) => p.port).join(", ");
  // Saving sets the OS only on a host that has none, so the line says so before it happens.
  // Each host is its own sentence; a newly learnt OS is a second one ("OS: Linux."), never a " · " join.
  const osPart = (os: HostOs | null, current: HostOs | null) => (os && !current ? ` OS: ${OS_LABELS[os]}.` : "");
  let servicesLine =
    scan && scanHost ? `Updates services on ${scanHost.name}: ${ports(scan.ports)}.${osPart(scan.os, scanHost.os)}` : null;
  if (!scan && kind === "command") {
    // First scan of a new box: the scan's open ports prove the IP, which becomes a host on save.
    const lines = newHostScans(draft, draftInput).map(({ ip, scan: s }) => `Updates services on ${ip}: ${ports(s.ports)}.${osPart(s.os, null)}`);
    if (lines.length) servicesLine = lines.join(" ");
  }

  return {
    draft,
    draftInput,
    autoTitle,
    titleInput: input.titleEdited ? input.title : autoTitle,
    selectedHost,
    flagKind,
    servicesLine,
    credentials,
    credentialsLine,
    canSave: kind === "screenshot" ? input.image !== null : input.text.trim() !== "",
    edits: {
      kind,
      title: userTitle ? input.title : autoTitle,
      titleEdited: userTitle,
      hostIds,
      ranOn: input.ranOn ?? draft.ranOn,
      observations: input.observations,
      returnedNothing: kind === "command" && input.returnedNothing,
      private: input.private,
      content,
      ...(adding.length
        ? { credentials: adding.map((c) => ({ username: c.username, domain: c.domain, secret: c.secret, type: c.type, ...(c.local ? { local: true } : {}), hostId: selectedHost?.id ?? null })) }
        : {}),
    },
  };
}


/**
 * The scans of a command's IPs that aren't hosts yet and show an open port (which proves the host; it is made on
 * save). Each IP is tried alone, so a multi-host scan gives each new IP its own section.
 */
export function newHostScans(
  draft: CaptureDraft,
  draftInput: DraftInput,
): { ip: string; scan: NonNullable<CaptureDraft["scan"]> }[] {
  if (draft.scan) return [];
  return draft.unknownScopeIps.flatMap((ip) => {
    const pending = { id: `new:${ip}`, name: ip, ip, column: "information-gathering" as const };
    const scan = buildDraft({ ...draftInput, kind: "command", hosts: [...draftInput.hosts, pending] }).scan;
    return scan?.hostId === pending.id && scan.ports.some((p) => OPEN_STATES.has(p.state.toLowerCase())) ? [{ ip, scan }] : [];
  });
}
