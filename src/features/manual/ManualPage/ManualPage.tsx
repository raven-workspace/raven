import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import type { ManualNote } from "../../../engines/manual/index";
import { lookupRows, type LookupRow } from "../../../engines/manual/lookup";
import { useLibrary } from "../../../engines/library/store";
import { isFreeKey, isTypingTarget, useKeydown } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { useFontsLoaded } from "../../../lib/useFontsLoaded";
import { RavenError } from "../../../types/errors";
import { Button, Disclosure, EmptyState, ErrorState, labelClass, useFadeOnChange, usePageShortcuts, type Hint } from "../../../ui/index";
import { HostChip, isHostPickKey, type HostChipHandle } from "../../arsenal/HostChip/HostChip";
import { useFillScope, useLastEngagementStore, type FillScope } from "../../arsenal/useFillScope";
import { useFillBase } from "../../commands/fillData";
import { AnswerCard } from "../AnswerCard/AnswerCard";
import { MANUAL_NOTE_ID, manualKeysBlocked } from "../keys";
import { MANUAL_QUERY, MANUAL_ROW } from "../searchPath";
import { jumpBehavior, ManualOutline, useOutlineSpy } from "../ManualOutline/ManualOutline";
import { ManualRail } from "../ManualRail/ManualRail";
import { NoteView } from "../NoteView/NoteView";
import { useManualStatus } from "../useManualStatus";
import { useManualStore, type ManualPlace } from "../useManualStore";
import { firstNote, useManualNotes, type ManualStatus } from "../useManualNotes";
import { cx } from "../../../lib/cx";
import { shortHostName } from "../../../lib/hostName";
import { WORKSPACE_SHELL } from "../../../lib/shell";
import "./ManualPage.scss";
import { useReferenceBase } from "../../workspace/referenceBase";
import { useOpenSettings } from "../../settings/settingsOverlay";

/** The "Opening the Manual…" line waits this long, so a quick load shows nothing. */
const LOADING_MS = 300;
/** Saving the place waits for the scroll to settle. */
const SAVE_MS = 200;

/** A note's route: under `base` (useReferenceBase) when the Manual is an editor tab. */
export const manualPath = (noteId: string, base = "") => `${base}/manual/${encodeURIComponent(noteId)}`;

/**
 * The Manual's keys, listed under the title bar's Shortcuts button (design spec §5.3: no hint line). ⌥H picks the host
 * only in the old shell; the workspace shell fills for Target, set in the chrome bar.
 */
const HINTS: Hint[] = [
  { keys: "/", label: "filter", priority: 1 },
  { keys: "↵", label: "copy command", priority: 1 },
  { keys: SHORTCUTS.copyAndLog, label: "copy and log", priority: 1 },
  { keys: SHORTCUTS.previousNote, label: "previous note", priority: 1 },
  { keys: "[ ]", label: "section", priority: 1 },
  ...(WORKSPACE_SHELL ? [] : [{ keys: "⌥H", label: "host", priority: 1 }]),
  { keys: "M", label: "focus the note", priority: 1 },
  { keys: "Esc", label: "back", priority: 1 },
];

/** Without notes only Esc applies. */
const HINTS_EMPTY: Hint[] = HINTS.slice(-1);

/** With a match bar: ⌥↓ ⌥↑ step through the matches and the first Esc clears the bar. */
const HINTS_SEARCH: Hint[] = [
  { keys: "⌥↓ ⌥↑", label: "next / previous match", priority: 1 },
  ...HINTS.slice(0, -1),
  { keys: "Esc", label: "clear search", priority: 1 },
];

/** With an answer card: the first Esc closes the card (the match bar stays). */
const HINTS_CARD: Hint[] = HINTS_SEARCH.map((h) => (h.keys === "Esc" ? { ...h, label: "close card" } : h));

/** No host: ⌘↵ copies but has nowhere to log, worded as the Arsenal words it. */
const noHost = (hints: Hint[]): Hint[] => hints.map((h) => (h.keys === SHORTCUTS.copyAndLog ? { ...h, label: "log (no host)" } : h));

/**
 * Where the Manual fills for. The workspace shell's tab fills for Target (the chrome bar's), and its full page
 * (`/manual`) has no Target, so no host; the old shell's Manual picks its own host with the host chip.
 */
function useManualScope(): FillScope {
  const scope = useFillScope();
  return WORKSPACE_SHELL && scope.remembered ? { ...scope, hostId: null } : scope;
}

const EMPTY_TITLE: Record<Exclude<ManualStatus, "loading" | "ready" | "error">, string> = {
  "never-imported": "Import your Field Manual to fill the Manual",
  "old-import": "Your last import is from before the Manual: import again to bring the notes in",
  empty: "Your last import found no Tools, Foundations or Reporting notes",
};

function ManualEmpty({ status }: { status: keyof typeof EMPTY_TITLE }) {
  const openSettings = useOpenSettings();
  return (
    <div className="manual-page__state">
      <EmptyState
        title={EMPTY_TITLE[status]}
        body="The Manual holds your Field Manual's Tools, Foundations and Reporting notes."
        action={<Button onClick={(e) => openSettings("field-manual", e.currentTarget)}>Open Field Manual settings</Button>}
      />
    </div>
  );
}

/**
 * Marks the `at`-th match current (`data-current` on each of its pieces) and returns the match count and its first
 * piece. Matches are counted by their `start` pieces, in document order. `at` −1 marks no match: then `lit` (a lookup
 * row a ⌘K landing chose, where the query matches nothing) is the row lit instead.
 */
function markCurrent(pane: HTMLElement, at: number, lit: HTMLElement | null = null): { count: number; el: HTMLElement | null } {
  let n = -1;
  let el: HTMLElement | null = null;
  for (const r of pane.querySelectorAll("tr[data-current-row]")) r.removeAttribute("data-current-row");
  for (const m of pane.querySelectorAll<HTMLElement>("mark[data-match]")) {
    if (m.dataset.match === "start") n++;
    const on = at >= 0 && n === at;
    if (on && !el) el = m;
    if (on) m.setAttribute("data-current", "");
    else m.removeAttribute("data-current");
  }
  // A match in a table lights its row.
  (el ? el.closest("tr") : lit)?.setAttribute("data-current-row", "");
  return { count: n + 1, el };
}

/** Row `row` of `anchor`'s table (a lookup row a ⌘K landing named), or null. */
const tableRow = (pane: HTMLElement, anchor: string, row: number): HTMLElement | null =>
  pane.querySelector<HTMLElement>(`[data-table="${CSS.escape(anchor)}"] tr[data-row="${row}"]`);

/** The index of the first match inside `el` (−1 with none), and how many matches come before `el`. */
function matchesIn(pane: HTMLElement, el: HTMLElement): { inside: number; before: number } {
  const starts = [...pane.querySelectorAll("mark[data-match=start]")];
  return {
    inside: starts.findIndex((m) => el.contains(m)),
    before: starts.filter((m) => !el.contains(m) && el.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_PRECEDING).length,
  };
}

/** The first match after `anchor`'s element in document order (0 without one, or with none after it). */
function firstAfter(pane: HTMLElement, anchor: string): number {
  const el = anchor ? pane.querySelector(`[id="${CSS.escape(anchor)}"]`) : null;
  if (!el) return 0;
  const starts = [...pane.querySelectorAll("mark[data-match=start]")];
  const i = starts.findIndex((m) => el.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING);
  return Math.max(0, i);
}

/** The reader column's rows: the Fills row, then the match bar and the answer card when they show, then the note. */
const ROWS = [undefined, "manual-page__column--3", "manual-page__column--4"];

/** The lookup row a match sits in (by its table's anchor and its row), or null in prose or any other table. */
function rowOf(note: ManualNote, el: HTMLElement | null): LookupRow | null {
  const anchor = el?.closest<HTMLElement>("[data-table]")?.dataset.table;
  const at = el?.closest<HTMLElement>("tr[data-row]")?.dataset.row;
  if (!anchor || at === undefined) return null;
  return lookupRows(note).find((r) => r.anchor === anchor && r.row === Number(at)) ?? null;
}

/** Focus without scrolling: the scroll is already where it should be. */
const focusQuietly = (el: HTMLElement | null | undefined) => el?.focus({ preventScroll: true });

/**
 * Focuses a jump target so the next Tab continues from it: a heading (or caption) or the block holding a match. An
 * element that can't take focus gets `tabindex="-1"` (never a tab stop of its own).
 */
function focusTarget(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) return;
  if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
  focusQuietly(el);
}

/** The note's top-level block (a paragraph, table, list or command) that holds `el`. */
const blockOf = (el: Element | null): Element | null => el?.closest("article > *") ?? null;

/** `at` −1: no match is current (a ⌘K landing lit a row the query does not match). */
function MatchBar({ query, at, count }: { query: string; at: number; count: number }) {
  return (
    <div
      role="status" aria-label="Search in this note"
      className="manual-page__match-bar"
    >
      <span className="manual-page__query"><span className="manual-page__query-label">Search </span><span className="manual-page__query-text">{query}</span></span>
      <span className={cx("manual-page__match-count", count === 0 && "manual-page__match-count--none")}>{count === 0 ? "No match in this note" : at < 0 ? `${count} ${count === 1 ? "match" : "matches"}` : `match ${at + 1} of ${count}`}</span>
    </div>
  );
}

const TONE = { ok: "manual-page__status--ok", warn: "manual-page__status--warn", muted: undefined } as const;

/**
 * The one status line: what the last copy, hold-back or jump said, right-aligned in the Fills row. It clears itself
 * after a moment, and when the note or the host changes. It truncates before the host's IP gives up any room.
 */
function StatusSlot() {
  const { text, tone } = useManualStatus();
  return <span role="status" className={cx("manual-page__status", TONE[tone])}>{text}</span>;
}

/** What the page's Esc needs of the answer card: close it if one shows (true when it did). */
type CardEsc = RefObject<(() => boolean) | null>;

function Reader({ notes, noteId, cardEscRef, onCard }: {
  notes: ManualNote[]; noteId: string | undefined; cardEscRef: CardEsc; onCard: (shown: boolean) => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const refBase = useReferenceBase();
  const note = noteId ? notes.find((n) => n.id === noteId) : undefined;
  const { engagementId, hostId, pending: scopePending } = useManualScope();
  const base = useFillBase(engagementId, hostId);
  const fontsLoaded = useFontsLoaded();
  /** Exam rules, fill data and web fonts are all in: the note's layout won't move again on its own. */
  const settled = base.examReady && fontsLoaded;
  const hostRef = useRef<HostChipHandle>(null);
  const setHostId = (id: string | null) => useLastEngagementStore.setState({ engagementId: engagementId || null, hostId: id });
  const { cards } = useLibrary();
  const noteKey = note?.id;
  useEffect(() => useManualStatus.getState().clear(), [noteKey]);
  // What a copy said was about the host it filled for: another host clears it.
  const hostKey = base.host?.id;
  useEffect(() => useManualStatus.getState().clear(), [hostKey]);

  const paneRef = useRef<HTMLElement>(null);
  // A newly opened note fades in where the last one was (arrows in the rail only move focus, so this is per open).
  useFadeOnChange(paneRef, note?.id);
  // The match bar: `?q=` marks every match in the note; the current one starts in the hash's section.
  const [params] = useSearchParams();
  const query = params.get(MANUAL_QUERY)?.trim() ?? "";
  const filterRef = useRef<HTMLInputElement>(null);
  /** The pane or anything in it has focus: the Fills row's hairline shows it. */
  const [paneFocused, setPaneFocused] = useState(false);
  /** The next note opened takes focus even from the rail (↵ in the filter). */
  const readNext = useRef(false);
  const [filter, setFilter] = useState("");
  const [outlineOpen, setOutlineOpen] = useState(false);
  /** The note on screen and its live scroll offset. */
  const shown = useRef<ManualPlace | null>(null);
  /** The scroll the next note opens at (the remembered place, or a ⌘[ return); set just before navigating. */
  const pendingScroll = useRef<ManualPlace | null>(null);
  /** ⌘[ is returning: the note being left is not pushed onto the history. */
  const returning = useRef(false);
  /** A restored scroll waiting for late layout (exam lines, filled text, web fonts) to settle: applied once more then. */
  const restored = useRef<ManualPlace | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const savePlace = () => {
    clearTimeout(saveTimer.current);
    if (shown.current) useManualStore.getState().setPlace(shown.current);
  };
  useEffect(() => () => savePlace(), []);

  // `/manual` (or a note that no longer exists): open the remembered place, else the first Foundations note.
  useEffect(() => {
    if (note) return;
    const place = useManualStore.getState().place;
    const remembered = !noteId && place && notes.some((n) => n.id === place.noteId) ? place : null;
    const target = remembered?.noteId ?? firstNote(notes)?.id;
    if (!target) return;
    pendingScroll.current = remembered ?? { noteId: target, scrollTop: 0 };
    void navigate(manualPath(target, refBase), { replace: true });
  }, [note, noteId, notes, navigate, refBase]);

  // A note opens: push the one left behind (unless ⌘[ is returning to it), then restore or reset the scroll.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!note || !pane) return;
    const left = shown.current;
    const store = useManualStore.getState();
    if (left && left.noteId !== note.id && !returning.current) store.push(left);
    returning.current = false;
    let top = 0;
    const pending = pendingScroll.current;
    pendingScroll.current = null;
    restored.current = null;
    if (pending?.noteId === note.id) {
      top = pending.scrollTop;
      if (top > 0 && !settled) restored.current = pending;
    }
    else if (location.hash) {
      const el = pane.querySelector(`[id="${CSS.escape(decodeURIComponent(location.hash.slice(1)))}"]`);
      if (el) {
        el.scrollIntoView?.({ block: "start" });
        top = pane.scrollTop;
      }
    }
    if (left?.noteId !== note.id || pending || location.hash) pane.scrollTop = top;
    // Arriving (M, the title-bar button, a link, ⌘[, ⌘K) puts focus in the note, so ↓ PgDn Space scroll it; a link to a
    // heading focuses that heading. A note opened from the rail keeps focus in the rail, to keep moving along it.
    const inRail = filterRef.current?.closest("nav")?.contains(document.activeElement) ?? false;
    if ((!inRail || readNext.current) && (left?.noteId !== note.id || pending || location.hash)) {
      const heading = !pending && location.hash ? pane.querySelector(`[id="${CSS.escape(decodeURIComponent(location.hash.slice(1)))}"]`) : null;
      if (heading) focusTarget(heading);
      else focusQuietly(pane);
    }
    readNext.current = false;
    shown.current = { noteId: note.id, scrollTop: pane.scrollTop };
    savePlace();
    // location.key: a link to a heading in the same note scrolls again.
  }, [note?.id, location.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Exam rules, fill data and web fonts (swapped in once loaded) arrive after the first paint and change the note's
  // height: once they have all settled, put the restored spot back once, whichever arrived last.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    const r = restored.current;
    if (!settled || !pane || !r) return;
    restored.current = null;
    if (shown.current?.noteId !== r.noteId) return;
    pane.scrollTop = r.scrollTop;
    shown.current = { noteId: r.noteId, scrollTop: pane.scrollTop };
  }, [settled]);

  const ids = useMemo(() => note?.outline.map((o) => o.id) ?? [], [note]);
  const spy = useOutlineSpy(paneRef, note?.id ?? "", ids);

  /** `before`: with `at` −1 (a lit row, no current match), how many matches come before that row (where ⌥↓ ⌥↑ go on from). */
  const [match, setMatch] = useState({ at: 0, count: 0, before: 0 });
  const matchAt = useRef(0);
  /** A ⌘K landing's lookup row the query does not match: lit (with its card) though no match is current. */
  const litRow = useRef<{ anchor: string; row: number } | null>(null);
  const lit = () => {
    const r = litRow.current;
    return r && paneRef.current ? tableRow(paneRef.current, r.anchor, r.row) : null;
  };
  /** The lookup row the current match sits in, and whether Esc closed its card (until the match moves). */
  const [card, setCard] = useState<{ row: LookupRow | null; closed: boolean; land?: boolean }>({ row: null, closed: false });
  const cardRow = query && !card.closed ? card.row : null;
  /** `focus`: the current match's block takes focus (a search landing, ⌥↓ ⌥↑), so the next Tab continues there. */
  /** `land`: a `?q=` landing, whose answer card (if any) then takes focus on its first command. */
  const showMatch = (at: number, scroll: boolean, focus = false, land = false) => {
    const pane = paneRef.current;
    if (!pane) return;
    // A landing or ⌥↓ ⌥↑ (`focus`) shows the card afresh; a quiet re-show of the same match (late fill data) keeps it closed.
    const same = !focus && matchAt.current === at;
    matchAt.current = at;
    litRow.current = null;
    const { count, el } = markCurrent(pane, at);
    setMatch({ at, count, before: 0 });
    const row = note ? rowOf(note, el) : null;
    setCard((c) => (same && c.row === row ? c : { row, closed: false, land }));
    if (scroll) el?.scrollIntoView?.({ block: "center" });
    if (focus && el) focusTarget(blockOf(el));
  };
  /** A ⌘K landing on a lookup row the query matches nothing in: the row lights and its card shows all the same. */
  const landRow = (el: HTMLElement, anchor: string, row: number, focus: boolean) => {
    const pane = paneRef.current;
    if (!pane) return;
    litRow.current = { anchor, row };
    matchAt.current = -1;
    const { count } = markCurrent(pane, -1, el);
    setMatch({ at: -1, count, before: matchesIn(pane, el).before });
    setCard({ row: note ? rowOf(note, el) : null, closed: false, land: focus });
    el.scrollIntoView?.({ block: "center" });
    if (focus) focusTarget(blockOf(el));
  };
  // After the hash's scroll above: a search lands on its match, not the section top.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!query) {
      litRow.current = null;
      pane?.querySelectorAll("tr[data-current-row]").forEach((r) => r.removeAttribute("data-current-row"));
    }
    if (!note || !pane || !query) return;
    const inRail = filterRef.current?.closest("nav")?.contains(document.activeElement) ?? false;
    const anchor = decodeURIComponent(location.hash.slice(1));
    // ⌘K → names the row the owner chose: land on it, never on another row of the same table that matches first.
    const rowAt = params.get(MANUAL_ROW);
    const target = anchor && rowAt !== null && /^\d+$/.test(rowAt) ? tableRow(pane, anchor, Number(rowAt)) : null;
    // A landing whose match gets an answer card with a command puts focus on that command instead (↵ copies it).
    if (target) {
      const { inside } = matchesIn(pane, target);
      if (inside >= 0) showMatch(inside, true, !inRail, !inRail);
      else landRow(target, anchor, Number(rowAt), !inRail);
    } else showMatch(firstAfter(pane, anchor), true, !inRail, !inRail);
  }, [note?.id, query, location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // Exam lines, filled text and web fonts (swapped in once loaded) arrive late and move the note: once they have all
  // settled, put the current match (or lit row) back in the middle, whichever arrived last.
  useLayoutEffect(() => {
    if (!settled || !query) return;
    const row = lit();
    if (row) row.scrollIntoView?.({ block: "center" });
    else showMatch(matchAt.current, true);
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  // Fill data and exam lines re-render the note's text: keep the current match marked (and the count right).
  useEffect(() => {
    const pane = paneRef.current;
    if (!note || !pane || !query) return;
    const obs = new MutationObserver(() => {
      const { count } = markCurrent(pane, matchAt.current, lit());
      setMatch((m) => (m.count === count ? m : { ...m, at: matchAt.current, count }));
    });
    obs.observe(pane, { childList: true, subtree: true, characterData: true });
    return () => obs.disconnect();
  }, [note, query]);

  const cardBoxRef = useRef<HTMLDivElement>(null);
  // A `?q=` landing's card takes focus on its first command row, if it has one (⌥↓ ⌥↑ leave focus on the note).
  useEffect(() => {
    if (card.land) cardBoxRef.current?.querySelector<HTMLElement>("[data-card-stop][role=group]")?.focus({ preventScroll: true });
  }, [card]);

  const closeCard = () => {
    // Focus in the card would be lost with it: it goes back to the note.
    if (document.activeElement?.closest("[aria-label=Answer]")) focusQuietly(paneRef.current);
    setCard((c) => ({ ...c, closed: true, land: false }));
  };
  const shownCard = !!(cardRow && note);
  // The card takes room from the pane above it: put the current match (or lit row) back in the middle, not at the
  // bottom edge the card pushed it to.
  const cardKey = cardRow && note ? `${cardRow.anchor}:${cardRow.row}` : "";
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!cardKey || !pane) return;
    (pane.querySelector("mark[data-current]") ?? pane.querySelector("tr[data-current-row]"))?.scrollIntoView?.({ block: "center" });
  }, [cardKey]);
  useEffect(() => {
    cardEscRef.current = shownCard ? () => (closeCard(), true) : null;
    onCard(shownCard);
  });
  useEffect(() => () => {
    cardEscRef.current = null;
    onCard(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = () => {
    const pane = paneRef.current;
    if (!pane || !shown.current) return;
    shown.current = { noteId: shown.current.noteId, scrollTop: pane.scrollTop };
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(savePlace, SAVE_MS);
  };

  /**
   * [ ] jump at once; an outline pick glides (instant under reduced motion). No navigation: the address and the
   * history stay as they are, so Esc still leaves the Manual in one press.
   */
  const goSection = (i: number, behavior?: ScrollBehavior) => {
    // The next Tab continues from the section, and ↓ PgDn Space scroll the note.
    focusTarget(spy.jump(i, behavior));
  };

  const open = (id: string, read = false) => {
    if (id !== note?.id) {
      readNext.current = read;
      void navigate(manualPath(id, refBase), { replace: true });
    } else if (read) focusQuietly(paneRef.current);
  };

  // A note link stays in the Manual's one history entry, so Esc always leaves the Manual.
  const onClickCapture = (e: ReactMouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const href = (e.target as Element).closest("a[href]")?.getAttribute("href");
    if (!href?.startsWith(`${refBase}/manual/`)) return;
    e.preventDefault();
    void navigate(href, { replace: true });
  };

  useKeydown((e) => {
    if (e.defaultPrevented || manualKeysBlocked()) return;
    if (matches(SHORTCUTS.previousNote, e)) {
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      const prev = useManualStore.getState().back();
      if (!prev) {
        useManualStatus.getState().set("No previous note", "muted");
        return;
      }
      if (!notes.some((n) => n.id === prev.noteId)) return;
      returning.current = true;
      pendingScroll.current = prev;
      void navigate(manualPath(prev.noteId, refBase), { replace: true });
      return;
    }
    if (query && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.code === "ArrowDown" || e.code === "ArrowUp")) {
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      if (match.count === 0) return;
      // From a lit row (no current match) the step goes on from the row: the next match after it, or the last before.
      const from = match.at < 0 ? match.before - (e.code === "ArrowDown" ? 1 : 0) : match.at;
      showMatch((from + (e.code === "ArrowDown" ? 1 : -1) + match.count) % match.count, true, true);
      return;
    }
    if (!WORKSPACE_SHELL && engagementId && isHostPickKey(e) && !isTypingTarget(e.target)) {
      e.preventDefault();
      hostRef.current?.open();
      return;
    }
    if (!isFreeKey(e)) return;
    if (e.key === "/") {
      e.preventDefault();
      filterRef.current?.focus();
      filterRef.current?.select();
    } else if (e.key === "]" || e.key === "[") {
      e.preventDefault();
      const to = spy.step(e.key === "]" ? 1 : -1);
      if (to >= 0) goSection(to);
    }
  });

  const pick = (i: number) => goSection(i, jumpBehavior());

  return (
    <div className="manual-page__reader">
      <ManualRail notes={notes} currentId={note?.id ?? null} filter={filter} onFilter={setFilter} filterRef={filterRef} onOpen={open} />
      <div className={cx("manual-page__column", ROWS[(query && note ? 1 : 0) + (shownCard ? 1 : 0)])}>
        {/* The Fills row: what the note's commands fill for, and where ⌘↵ logs; kept above the scroll so it never moves. */}
        <div
          data-host-row="" {...(paneFocused ? { "data-pane-focused": "" } : {})}
          className="manual-page__host-row"
        >
          {WORKSPACE_SHELL ? (
            // Target fills the note; change it in the chrome bar. Nothing here picks another host.
            <>
              <span className="manual-page__fills">Fills for</span>
              {base.host ? (
                <>
                  <span title={base.host.name} className="manual-page__host">{shortHostName(base.host.name)}</span>
                  <span data-testid="manual-host-ip" className="manual-page__host-ip">{base.host.ip ?? ""}</span>
                </>
              ) : (
                <span className="manual-page__no-host">No host</span>
              )}
            </>
          ) : engagementId ? (
            <>
              <div data-host-chip-cell="" className="manual-page__host-cell">
                <HostChip ref={hostRef} hosts={base.d.hosts} loadError={base.d.hostsError} value={base.host?.id ?? null} onChange={setHostId} align="start" className="manual-page__host-chip" />
              </div>
              <span data-testid="manual-host-ip" className="manual-page__host-ip">{base.host?.ip ?? ""}</span>
            </>
          ) : (
            !scopePending && <span className="manual-page__no-engagement">No active engagement</span>
          )}
          <StatusSlot />
        </div>
        {query && note && <MatchBar query={query} at={match.at} count={match.count} />}
        {/* The answer card: fixed above the note's scroll (it never moves with the note), its own scroll past 40vh. */}
        {cardRow && note && (
          <div ref={cardBoxRef} className="manual-page__card-box">
            <AnswerCard key={`${cardRow.anchor}:${cardRow.row}`} row={cardRow} base={base} onClose={closeCard} />
          </div>
        )}
        <section
          id={MANUAL_NOTE_ID} ref={paneRef} aria-label="Note" tabIndex={-1} onScroll={onScroll}
          onFocus={() => setPaneFocused(true)} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setPaneFocused(false)}
          className="manual-page__pane"
        >
          {note && (
            <>
              {note.outline.length > 0 && (
                <div className="manual-page__inline-outline">
                  <Disclosure label="On this page" count={note.outline.length} open={outlineOpen} onOpenChange={setOutlineOpen}>
                    <nav aria-label="On this page" className="manual-page__inline-outline-nav">
                      <ManualOutline key={note.id} outline={note.outline} current={spy.current} onPick={pick} />
                    </nav>
                  </Disclosure>
                </div>
              )}
              <div onClickCapture={onClickCapture} className="manual-page__note">
                <NoteView key={note.id} note={note} notes={notes} cards={cards} hostId={hostId} engagementId={engagementId} query={query} />
              </div>
            </>
          )}
        </section>
      </div>
      <aside aria-label="Outline" className="manual-page__aside">
        {/* Sticky, so the label never scrolls away while the aside follows a long outline. */}
        <h2 data-outline-head="" className={cx(labelClass, "manual-page__aside-head")}>On this page</h2>
        {note && (
          <nav aria-label="On this page" className="manual-page__aside-nav">
            <ManualOutline key={note.id} outline={note.outline} current={spy.current} onPick={pick} follow />
          </nav>
        )}
      </aside>
    </div>
  );
}

/**
 * `/manual` and `/manual/:noteId`: the Field Manual's Tools, Foundations and Reporting notes as a reader. The rail and
 * the outline stay put; only the note scrolls. Opens at the remembered place; Esc leaves to where the owner came from.
 */
export function ManualPage() {
  const { notes, status, error, retry } = useManualNotes();
  const { noteId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // Fixed at entry: moves inside the Manual replace its one history entry, so going back always leaves it.
  const [firstEntry] = useState(() => location.key === "default");
  const [params] = useSearchParams();
  const searching = !!params.get(MANUAL_QUERY)?.trim();
  const scope = useManualScope();
  const { host } = useFillBase(scope.engagementId, scope.hostId);
  const cardEscRef: CardEsc = useRef(null);
  const [cardShown, setCardShown] = useState(false);
  // A load that is still going after 300ms says so; a fast one shows nothing. Each load starts quiet: one that ends
  // clears the flag, so a quick Retry after a slow failed load shows nothing either.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (status !== "loading") return;
    const t = setTimeout(() => setSlow(true), LOADING_MS);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [status]);

  useKeydown((e) => {
    if (e.key !== "Escape" || e.defaultPrevented || manualKeysBlocked()) return;
    if (isTypingTarget(e.target)) {
      (e.target as HTMLElement).blur();
      return;
    }
    e.preventDefault();
    // An answer card closes first (the match bar stays).
    if (cardEscRef.current?.()) return;
    // The first Esc clears the match bar (the note stays where it is), the next leaves.
    if (searching) void navigate({ pathname: location.pathname }, { replace: true });
    else void (firstEntry ? navigate("/") : navigate(-1));
  });

  const base = searching ? (cardShown ? HINTS_CARD : HINTS_SEARCH) : HINTS;
  const hints = useMemo(
    () => (status !== "ready" ? HINTS_EMPTY : scope.engagementId && host ? base : noHost(base)),
    [status, scope.engagementId, host, base],
  );
  usePageShortcuts("Manual", hints);

  let body = null;
  if (status === "ready") body = <Reader notes={notes} noteId={noteId} cardEscRef={cardEscRef} onCard={setCardShown} />;
  else if (status === "error") {
    body = (
      <div className="manual-page__state">
        <ErrorState
          title="Couldn't load the Manual"
          hint="Retry. If it keeps failing, import the Field Manual again from Settings."
          onRetry={retry}
          detail={RavenError.from(error).message}
        />
      </div>
    );
  } else if (status !== "loading") body = <ManualEmpty status={status} />;
  else if (slow) body = <p className="manual-page__loading">Opening the Manual…</p>;
  return (
    <main aria-label="Manual" className="raven-page manual-page">
      {body ?? <div />}
    </main>
  );
}
