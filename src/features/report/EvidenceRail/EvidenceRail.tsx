import { XIcon } from "@phosphor-icons/react";
import type { Editor } from "prosekit/core";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  isPortScan,
  machinesInOrder,
  PAGE_PHASES,
  PHASE_TITLE,
  entriesOnPage,
  placementPlan,
  targetCredentials,
  type Phase,
  type ReportData,
  type ReportMeta,
  type ReportNode,
  type ReportTarget,
  keptFromReport,
} from "../../../engines/report/index";
import { openThreads } from "../../../engines/notes/threads";
import { detectAndParseScan } from "../../../engines/parse/scan";
import { cx } from "../../../lib/cx";
import { isDialogOpen, isTypingTarget } from "../../../lib/keys";
import { SHORTCUTS } from "../../../lib/shortcuts";
import type { Credential } from "../../../types/credentials";
import type { LogEntry } from "../../../types/log";
import { BELOW_TITLE_BAR, Button, IconButton, KeyText, labelClass, Tooltip, useDrawerPresence } from "../../../ui/index";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../ui/shadcn/tabs";
import { KIND_LABELS } from "../../log/kindLabels";
import { insertEntry } from "../editor/pageActions";
import { hasPageCursor } from "../editor/ReportEditor/ReportEditor";
import { popupOpen } from "../popupOpen";
import { clockTime } from "../../engagements/format";
import "./EvidenceRail.scss";

type RailTab = "unused" | "notes" | "creds";


/** Host-linked, non-private entries (any host of the target) with no block on the page sourced from them
 *  (`entriesOnPage`), in time order. An entry behind an operator-reason attempt never shows. */
export function unusedEntries(data: ReportData, target: ReportTarget, doc: ReportNode): LogEntry[] {
  const onPage = entriesOnPage(doc, data);
  return data.log
    .filter((e) => !keptFromReport(data, e) && !onPage.has(e.id) && e.hostIds.some((h) => target.hostIds.includes(h)))
    .sort((a, b) => a.at - b.at || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/** One row of the log column: the entry, one line of what it showed, and why it may already be covered. */
export interface RailRow {
  entry: LogEntry;
  line: string;
  /** A port scan whose open ports are all in the port table; a failed attempt, listed in Also tested. */
  note?: "in-ports" | "in-tested";
}

/** One phase of a machine's log that is not in the report. */
export interface RailGroup {
  hostId: string;
  phase: Phase;
  label: string;
  rows: RailRow[];
}

const outputsOf = (e: LogEntry) => (e.content.kind === "command" ? e.content.blocks.map((b) => b.output ?? "") : []);
const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== "");

/** The scan's open ports, all already in the host's services (the port table lists them). */
function scanInPortTable(data: ReportData, hostId: string, e: LogEntry): boolean {
  if (!isPortScan(e)) return false;
  const open = outputsOf(e).flatMap((o) => detectAndParseScan(o)?.ports.filter((p) => p.state === "open").map((p) => p.port) ?? []);
  const known = new Set(data.services.filter((s) => s.hostId === hostId).map((s) => s.port));
  return open.length > 0 && open.every((p) => known.has(p));
}

function railRow(data: ReportData, hostId: string, e: LogEntry): RailRow {
  const outputs = outputsOf(e);
  const line = outputs.map(firstLine).find((l) => l != null) ?? firstLine(e.observations ?? "") ?? "no output";
  const tested = data.attempts.some((a) => a.logEntryId === e.id && !a.private && a.reasonKind !== "operator");
  const note = scanInPortTable(data, hostId, e) ? "in-ports" : tested ? "in-tested" : undefined;
  return { entry: e, line, ...(note ? { note } : {}) };
}

/**
 * The log column (§10.1): the target's log that is not in the report, per machine (in page order) and phase (the
 * placement plan's `phaseOf`, where `phaseInsertAt` would place it), time order inside each group. Private entries and operator-reason attempts never
 * show.
 */
export function railGroups(data: ReportData, target: ReportTarget, doc: ReportNode): RailGroup[] {
  const plan = placementPlan(data, target);
  const placed = unusedEntries(data, target, doc).map((e) => {
    const { hostId, phase } = plan.phaseOf(e);
    return { hostId, phase, entry: e };
  });
  return machinesInOrder(data, target).flatMap((hostId) =>
    PAGE_PHASES.flatMap((phase) => {
      const rows = placed.filter((p) => p.hostId === hostId && p.phase === phase).map((p) => railRow(data, hostId, p.entry));
      return rows.length > 0 ? [{ hostId, phase, label: PHASE_TITLE[phase]!, rows }] : [];
    }),
  );
}

const NOTE_TEXT: Record<NonNullable<RailRow["note"]>, string> = {
  "in-ports": "in the port table already",
  "in-tested": "in Also tested",
};

/** What an entry's row leads with: the first command of a command entry, else its title. */
const commandOf = (e: LogEntry) => (e.content.kind === "command" ? e.content.blocks[0]?.command?.split("\n")[0] : undefined) || e.title;

function RailItem({ row, onAct }: { row: RailRow; onAct(row: RailRow, from: HTMLElement | null): void }) {
  const { entry, line, note } = row;
  const lead = commandOf(entry);
  const onKey = (ev: KeyboardEvent<HTMLLIElement>) => {
    const li = ev.currentTarget;
    if (ev.target !== li) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      onAct(row, li);
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const rows = [...(li.closest("[data-rail-log]")?.querySelectorAll<HTMLElement>("li[data-rail-row]") ?? [])];
      rows[rows.indexOf(li) + (ev.key === "ArrowDown" ? 1 : -1)]?.focus();
    }
  };
  return (
    <li
      tabIndex={0}
      data-rail-row=""
      aria-label={`${entry.title}, ${KIND_LABELS[entry.kind]} at ${clockTime(entry.at)}`}
      onKeyDown={onKey}
      className="evidence-rail__row"
    >
      <span className="evidence-rail__row-body">
        <span className="evidence-rail__row-lead" title={lead}>
          <time dateTime={new Date(entry.at).toISOString()} className="evidence-rail__row-time">
            {clockTime(entry.at)}
          </time>{" "}
          <span className="evidence-rail__row-what">{lead}</span>
        </span>
        <span
          className="evidence-rail__row-line"
          title={line}
          data-audit-allow="tiny-text"
          data-audit-reason="The first output line is code at 12, as the Report artboards draw it (design spec §5.7)"
        >
          {line}
        </span>
        {note && <span className="evidence-rail__row-note">{NOTE_TEXT[note]}</span>}
      </span>
      <Tooltip
        content={
          <>
            <span>Add to the step you're on, else the end of its phase</span>
            <span className="tooltip__key"><KeyText keys={SHORTCUTS.insertEvidence} /></span>
          </>
        }
      >
        <Button size="sm" aria-label={note ? `Add ${entry.title}, ${NOTE_TEXT[note]}` : `Add ${entry.title}`} onClick={(e) => onAct(row, e.currentTarget.closest("li"))}>
          + add
        </Button>
      </Tooltip>
    </li>
  );
}

function LogTab({
  data,
  target,
  meta,
  groups,
  editor,
  onInserted,
}: {
  data: ReportData;
  target: ReportTarget;
  meta: ReportMeta;
  groups: RailGroup[];
  editor: Editor | null;
  onInserted(entryId: string): void;
}) {
  const act = (row: RailRow, li: HTMLElement | null) => {
    if (!editor) return;
    // Focus stays in the column, as the row is about to leave it: on the next row, else the one before, else the column
    // itself. By ↵, ⌘↵ or + add (a click doesn't focus a button in WebKit, so focus may be anywhere by then).
    if (li) {
      const rows = [...(li.closest("[data-rail-log]")?.querySelectorAll<HTMLElement>("li[data-rail-row]") ?? [])];
      const i = rows.indexOf(li);
      const next = rows[i + 1] ?? rows[i - 1] ?? li.closest<HTMLElement>("aside");
      next?.focus();
    }
    insertEntry(editor, data, target, row.entry, hasPageCursor(editor), meta);
    onInserted(row.entry.id);
  };

  if (groups.length === 0) return <p className="evidence-rail__empty">Everything logged on this target is in the report.</p>;
  const name = (id: string) => data.hosts.find((h) => h.id === id)?.name ?? "Host";
  const hosts = [...new Set(groups.map((g) => g.hostId))];
  return (
    <div role="group" aria-label="Unused log entries" data-rail-log="" className="evidence-rail__stack">
      {hosts.map((hostId) => (
        <section key={hostId} aria-label={`${name(hostId)} log`} className="evidence-rail__host">
          <h3 className={labelClass}>
            <span>{`${name(hostId)} log`}</span>{" "}
            <span className="evidence-rail__host-label-note">not in the report</span>
          </h3>
          {groups
            .filter((g) => g.hostId === hostId)
            .map((g) => (
              <section key={g.phase} className="evidence-rail__phase-block">
                <h4 className="evidence-rail__phase">{g.label}</h4>
                <ul aria-label={hosts.length > 1 ? `${name(hostId)} ${g.label}` : g.label} className="evidence-rail__log">
                  {g.rows.map((r) => (
                    <RailItem key={r.entry.id} row={r} onAct={act} />
                  ))}
                </ul>
              </section>
            ))}
        </section>
      ))}
    </div>
  );
}

/** A note's lines, read-only; an open thread (`? `) is marked with a dot. */
function NoteLines({ body }: { body: string }) {
  const threads = new Set(openThreads(body).map((t) => t.line));
  return (
    <div className="evidence-rail__note">
      {body.split("\n").map((line, i) => (
        <p key={i} className="evidence-rail__note-line">
          <span aria-hidden className={cx("evidence-rail__dot", threads.has(i) && "evidence-rail__dot--thread")} />
          <span>
            {threads.has(i) && <span className="evidence-rail__sr">Open thread: </span>}
            {line}
          </span>
        </p>
      ))}
    </div>
  );
}

function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="evidence-rail__block">
      <h3 className={labelClass}>{label}</h3>
      {children}
    </section>
  );
}

function NotesTab({ data, target, didWell }: { data: ReportData; target?: ReportTarget; didWell: boolean }) {
  const name = (id: string) => data.hosts.find((h) => h.id === id)?.name ?? "Host";
  const notes = data.notes
    .filter((n) => !n.private && n.body.trim() !== "" && (n.hostId === null || target?.hostIds.includes(n.hostId)))
    .sort((a, b) => (a.hostId === null ? 1 : 0) - (b.hostId === null ? 1 : 0) || name(a.hostId ?? "").localeCompare(name(b.hostId ?? "")));
  const ruledOut = target ? data.ruledOut.filter((r) => !r.private && r.hostId !== null && target.hostIds.includes(r.hostId)) : [];
  const controls = didWell ? data.attempts.filter((a) => !a.private && a.reasonKind === "control") : [];
  if (notes.length === 0 && ruledOut.length === 0 && controls.length === 0) {
    return <p className="evidence-rail__empty">No notes for this page yet. Write them in the notes panel (N).</p>;
  }
  return (
    <div className="evidence-rail__stack">
      {notes.map((n) => (
        <Block key={n.ownerId} label={n.hostId === null ? "Engagement note" : `${name(n.hostId)} note`}>
          <NoteLines body={n.body} />
        </Block>
      ))}
      {ruledOut.length > 0 && (
        <Block label="Ruled out">
          <ul className="evidence-rail__list">
            {ruledOut.map((r) => (
              <li key={r.id} className="evidence-rail__list-item">
                <span className="evidence-rail__text">{r.text}</span>
                {r.reason && <span className="evidence-rail__meta">{r.reason}</span>}
              </li>
            ))}
          </ul>
        </Block>
      )}
      {controls.length > 0 && (
        <Block label="What the targets did well">
          <ul className="evidence-rail__list">
            {controls.map((a) => (
              <li key={a.id} className="evidence-rail__list-item">
                <span className="evidence-rail__text">{a.title}</span>
                {a.reason && <span className="evidence-rail__meta">{a.reason}</span>}
              </li>
            ))}
          </ul>
        </Block>
      )}
    </div>
  );
}

const who = (c: Pick<Credential, "username" | "domain">) => (c.domain ? `${c.domain}\\${c.username}` : c.username);

function CredsTab({ data, target }: { data: ReportData; target: ReportTarget }) {
  const name = (id: string) => data.hosts.find((h) => h.id === id)?.name ?? "Host";
  // Found here, local here, tried here and it worked (nxc, hydra), or used in a login here; and the access gained.
  const { credentials: creds, access: grants } = useMemo(() => targetCredentials(data, target.hostIds), [data, target.hostIds]);
  if (creds.length === 0 && grants.length === 0) {
    return <p className="evidence-rail__empty">No credential results or access recorded for this target.</p>;
  }
  return (
    <div className="evidence-rail__stack">
      {creds.length > 0 && (
        <Block label="Credentials">
          <ul className="evidence-rail__list">
            {creds.map((c) => (
              <li key={c.key} className="evidence-rail__list-item evidence-rail__list-item--clip">
                <span className="evidence-rail__who" title={who(c)}>
                  {who(c)}
                </span>
                <span className="evidence-rail__meta">
                  {c.type}, {c.ties.join("; ")}
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}
      {grants.length > 0 && (
        <Block label="Access">
          <ul className="evidence-rail__list">
            {grants.map(({ grant: g, user }) => (
              <li key={g.id} className="evidence-rail__list-item">
                <span className="evidence-rail__text">
                  {user ? who(user) : "Unknown user"} on {name(g.hostId)}: {g.level}
                </span>
                {g.via && <span className="evidence-rail__meta">{g.via}</span>}
              </li>
            ))}
          </ul>
        </Block>
      )}
    </div>
  );
}

/**
 * The evidence rail: the log column (the target's log not in the report, by phase, `railGroups`), the notes, and the target's credentials. Without a target (a front-matter
 * page) only the notes are shown.
 */
export function EvidenceRail({
  target,
  data,
  doc,
  editor,
  didWell = false,
  meta = {},
  onInserted,
}: {
  target?: ReportTarget;
  data: ReportData;
  doc: ReportNode;
  editor: Editor | null;
  /** The report's meta, for the draft's placement of an entry. */
  meta?: ReportMeta;
  /** The Summary is open: list the controls that blocked attempts under "What the targets did well". */
  didWell?: boolean;
  onInserted(entryId: string): void;
}) {
  const [tab, setTab] = useState<RailTab>("unused");
  const groups = useMemo(() => (target ? railGroups(data, target, doc) : []), [data, target, doc]);
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  const active: RailTab = target ? tab : "notes";
  return (
    <Tabs value={active} onValueChange={(v) => setTab(v as RailTab)} className="evidence-rail">
      <TabsList aria-label="Evidence">
        {target && <TabsTrigger value="unused">{`Unused (${count})`}</TabsTrigger>}
        <TabsTrigger value="notes">Notes</TabsTrigger>
        {target && <TabsTrigger value="creds">Creds</TabsTrigger>}
      </TabsList>
      {target && (
        <TabsContent value="unused">
          <LogTab data={data} target={target} meta={meta} groups={groups} editor={editor} onInserted={onInserted} />
        </TabsContent>
      )}
      <TabsContent value="notes">
        <NotesTab data={data} target={target} didWell={didWell} />
      </TabsContent>
      {target && (
        <TabsContent value="creds">
          <CredsTab data={data} target={target} />
        </TabsContent>
      )}
    </Tabs>
  );
}


/** The rail as a drawer from the right edge (under 1200px): E or the tab row's Evidence button toggles it, Esc and the
 *  X close it. */
export function EvidenceDrawer({
  open,
  focusKey,
  focusIn,
  onClose,
  children,
}: {
  open: boolean;
  /** Changing it while open moves focus in again (⌥3, or To do, on an open drawer). */
  focusKey: number;
  /** Where focus goes in it, on opening and on a new `focusKey`: by default the evidence tabs' open tab. */
  focusIn?(drawer: HTMLElement): void;
  onClose(): void;
  children: React.ReactNode;
}) {
  const [present, ref] = useDrawerPresence<HTMLElement>(open);
  // Opening moves focus to the rail's tabs; closing gives it back to where it was.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (before?.isConnected) before.focus();
    };
  }, [open]);
  const focusInRef = useRef(focusIn);
  useEffect(() => {
    focusInRef.current = focusIn;
  });
  useEffect(() => {
    const drawer = ref.current;
    if (!open || !present || !drawer) return;
    if (focusInRef.current) focusInRef.current(drawer);
    else drawer.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [open, present, focusKey, ref]);
  // Esc closes the drawer before anything else hears it: in the capture phase, so the engagement's own Esc (back to
  // the dashboard), registered before the drawer mounted, never runs first.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      // Esc meant for something else stays its: typing in a field or the page, an open menu, list or popover.
      if (e.key !== "Escape" || e.defaultPrevented || isDialogOpen() || isTypingTarget(e.target) || popupOpen()) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  if (!present) return null;
  return (
    <aside
      ref={ref}
      // Focusable from script: focus lands here once its last log row is added.
      tabIndex={-1}
      aria-label="Evidence"
      className={`evidence-drawer ${BELOW_TITLE_BAR}`}
    >
      <header className="evidence-drawer__header">
        <h2 className={labelClass}>Evidence</h2>
        <IconButton icon={XIcon} label="Close" shortcut="Esc" onClick={onClose} />
      </header>
      <div className="evidence-drawer__body">{children}</div>
    </aside>
  );
}
