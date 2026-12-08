import { MagnifyingGlass } from "@phosphor-icons/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { credLabel } from "../../../engines/credentials/labels";
import { useLibrary, useToolkit } from "../../../engines/library/store";
import { reportError } from "../../../lib/lockSignal";
import { Dialog, Kbd } from "../../../ui/index";
import { copyKey } from "../../commands/copyCommand";
import { copyTo, useCommandCopy } from "../../commands/useCommandCopy";
import { useArsenalStore } from "../../arsenal/useArsenalStore";
import { useFillScope, useLastEngagementStore } from "../../arsenal/useFillScope";
import { CredChip, isCredPickKey } from "../../arsenal/CredChip/CredChip";
import type { CredChipHandle } from "../../arsenal/CredChip/CredChip";
import { CommandPreview, fillPreview, toolPrefill } from "../../arsenal/CommandPreview/CommandPreview";
import { HostChip, isHostPickKey } from "../../arsenal/HostChip/HostChip";
import type { HostChipHandle } from "../../arsenal/HostChip/HostChip";
import { useCredPickStore } from "../../checklist/credPick";
import { ResultList } from "../../arsenal/ResultList/ResultList";
import type { ResultGroup, ResultRow } from "../../arsenal/ResultList/ResultList";
import { useFillBase } from "../../commands/fillData";
import { GENERATORS } from "../generators";
import type { GeneratorId } from "../../../engines/payloads/types";
import { usePayloadsStore } from "../../payloads/usePayloadsStore";
import { useManualNotes } from "../../manual/useManualNotes";
import { manualSearchPath } from "../../manual/searchPath";
import { capGroups, searchPalette, withoutSecrets, type EngagementItem, type PaletteActionId, type PaletteResult } from "../search";
import { loggedLines, nextCommands, recentEntries } from "../../../engines/palette/nextRecent";
import { useChecklist } from "../../checklist/queries";
import { goalFillInput } from "../../checklist/goalCommands";
import { servicesByHostOf } from "../../checklist/state";
import { commandText, type FilledCommand } from "../../commands/filledCommand";
import { autoFill } from "../../arsenal/fillTokens";
import { MASK } from "../../credentials/MaskedSecret/MaskedSecret";
import { clockTime } from "../../engagements/format";
import { openInLog } from "../../log/editInLog";
import type { EditArrival } from "../../log/editInLog";
import { shortHostName } from "../../../lib/hostName";
import { WORKSPACE_SHELL } from "../../../lib/shell";
import { PALETTE_PLACEHOLDER, usePaletteStore } from "../usePaletteStore";
import type { SuggestContext } from "../suggest";
import { RavenError } from "../../../types/errors";
import "./Palette.scss";
import { keyLabel, matches, SHORTCUTS } from "../../../lib/shortcuts";
import { cx } from "../../../lib/cx";
import { useReferenceBase, useReferencesReachable } from "../../workspace/referenceBase";
import { useVaultLockAndClear } from "../../vault/VaultGate/VaultGate";

const MAX_RESULTS = 30;

type PaletteRow = ResultRow & { result: PaletteResult };
const paletteRow = (result: PaletteResult): PaletteRow => ({
  result, id: `palette-${result.type}-${result.id}`, title: result.title,
  tag:
    result.type === "command" ? result.command.tool
    : result.type === "item" ? result.item.kind
    // A recent log entry's time of day (design §6.3, Nothing typed).
    : result.type === "recent" ? clockTime(result.entry.at)
    : result.type === "more" ? ""
    : result.type === "manual" ? result.line
    // An action's own key, as its tooltip would show it.
    : result.type === "action" ? keyLabel(result.keys)
    : result.type,
  // An action's key is a key hint: set in mono, through KeyText, which draws Shift as an icon.
  mono: result.type === "command" || result.type === "action" || result.type === "recent",
  ...(result.type === "action" ? { keys: result.keys } : {}),
  // A Manual hit's matching line goes under its title, so the title stays whole.
  stack: result.type === "manual",
  // A lookup row is titled with its command, so it reads as one (design §6.3, Other states).
  monoTitle: result.type === "command" && "lookup" in result,
});

function PaletteBody({ engagementId, hostId: openedHostId, remembered, onClose }: { engagementId: string; hostId: string | null; remembered: boolean; onClose: (opts?: { handOff?: boolean }) => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  // Arsenal and Manual open where the palette is: full pages, or editor tabs inside an engagement (workspace shell).
  const refBase = useReferenceBase();
  // With no engagement open (workspace shell) a Manual or More in Arsenal hit opens nothing and closes the palette, as
  // card, command and generator hits do there (useOpenView). What ⌘K should offer here is RAV-279.
  const referencesReachable = useReferencesReachable();
  const { notes } = useManualNotes();
  const library = useLibrary();
  const { toolkit } = useToolkit();
  // The chip picks another host for this search only; typed values never carry over to it.
  const [hostId, setHostId] = useState(openedHostId);
  const { d, host, cred, credOwnerId, makeInput, exam } = useFillBase(engagementId, hostId);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const pickerRef = useRef<HostChipHandle>(null);
  const credRef = useRef<CredChipHandle>(null);
  const pickHost = (id: string | null) => {
    setHostId(id);
    setOverrides({});
  };
  const [status, setStatus] = useState<string>();
  const searchRef = useRef<HTMLInputElement>(null);
  const fieldEls = useRef(new Map<string, HTMLInputElement>());
  const lockAndClear = useVaultLockAndClear();
  // What each app action does, by its id.
  const actions: Record<PaletteActionId, (() => void) | null> = { "lock-and-clear": lockAndClear };

  const items = useMemo<EngagementItem[]>(() => {
    if (!engagementId) return [];
    const out: EngagementItem[] = [];
    // Log and note text is searched with the engagement's known secrets cut out: a password never finds anything.
    const secrets = (d.credentials ?? []).map((c) => c.secret);
    for (const e of d.log ?? []) {
      const raw = e.content.kind === "command" ? e.content.blocks.map((b) => b.command).join("\n") : e.content.kind === "note" ? e.content.text : "";
      out.push({ id: e.id, kind: e.kind === "note" ? "note" : "log", title: e.title, text: withoutSecrets(raw, secrets) });
    }
    // Credential labels only: a secret is never searched or shown.
    for (const c of d.credentials ?? []) out.push({ id: c.id, kind: "credential", title: credLabel(c), text: "" });
    for (const h of d.hosts) out.push({ id: h.id, kind: "host", title: h.name, text: h.ip ?? "" });
    return out;
  }, [engagementId, d.log, d.credentials, d.hosts]);

  const found = useMemo(
    () =>
      searchPalette(query, {
        library: library.commands, cards: library.cards, generators: GENERATORS, engagementItems: items, notes,
        exam,
      }),
    [query, items, notes, exam, library],
  );
  // Nothing typed, in an engagement (design §6.3): what you'd pick from next for the chips' host, not the whole Arsenal.
  const typed = query.trim() !== "";
  const { byOwner } = useChecklist(engagementId, engagementId !== "");
  const hostState = host ? byOwner.get(host.id) : undefined;
  const opening = useMemo<ResultGroup<PaletteRow>[] | null>(() => {
    if (typed || !engagementId) return null;
    const log = d.log ?? [];
    const next = host && d.engagement
      ? nextCommands({
          host, engagement: d.engagement, hosts: d.hosts, servicesByHost: servicesByHostOf(d.services ?? []), state: hostState ?? {},
          library: library.commands, exam, log,
        })
      : [];
    const recent = recentEntries(log, host?.id ?? null);
    const name = host ? shortHostName(host.name) : null;
    return [
      ...(next.length > 0 ? [{
        key: "next", label: `Next for ${name}`,
        rows: next.map(({ command, msfMarker, goalId }) => paletteRow({ type: "command", id: command.id, title: command.title, command, msfMarker, goalId })),
      }] : []),
      ...(recent.length > 0 ? [{
        key: "recent", label: name ? `Recent on ${name}` : "Recent",
        rows: recent.map((entry) => paletteRow({ type: "recent", id: entry.id, title: entry.title, entry })),
      }] : []),
    ];
  }, [typed, engagementId, host, hostState, d.engagement, d.hosts, d.services, d.log, library, exam]);

  // Lookup rows first (the answer, its commands ready to fill), then Arsenal categories (the drawer's rows), then one
  // group for the engagement, then the Manual. Each list stops at MAX_RESULTS; Lookup rows never count against the Arsenal's.
  const searched = useMemo<ResultGroup<PaletteRow>[]>(() => {
    const arsenal = capGroups(found.groups, MAX_RESULTS).map((g) => ({ key: g.category, label: g.label, rows: g.hits.map(paletteRow) }));
    const out: ResultGroup<PaletteRow>[] = [
      // App actions first: there are few, and only a query naming one lists it.
      ...(found.actions.length > 0 ? [{ key: "actions", label: "Actions", rows: found.actions.map(paletteRow) }] : []),
      ...found.lookups.map((g) => ({ key: g.key, lead: { code: g.code, text: g.text }, rows: g.results.map(paletteRow) })),
      ...arsenal,
    ];
    // The cap only keeps the dialog short: what it left out is one row away in the Arsenal, never silently dropped.
    const left = found.groups.reduce((n, g) => n + g.hits.length, 0) - arsenal.reduce((n, g) => n + g.rows.length, 0);
    if (left > 0) out.push({ key: "more", rows: [paletteRow({ type: "more", id: "more", count: left, title: `${left} more, open in the Arsenal` })] });
    if (found.items.length > 0) out.push({ key: "engagement", label: "This engagement", rows: found.items.slice(0, MAX_RESULTS).map(paletteRow) });
    if (found.manual.length > 0) out.push({ key: "manual", label: "Manual", rows: found.manual.map(paletteRow) });
    return out;
  }, [found]);
  const rowGroups = opening ?? searched;
  const results = useMemo(() => rowGroups.flatMap((g) => g.rows.map((r) => r.result)), [rowGroups]);
  const index = Math.min(selected, Math.max(0, results.length - 1));
  const current: PaletteResult | undefined = results[index];

  const machines = d.settings?.machines;
  const secrets = useMemo(() => (d.credentials ?? []).map((c) => c.secret), [d.credentials]);
  const filled = useMemo(() => {
    if (current?.type === "command") {
      // A Next command fills as its step does on the Next tab: the step's {FILE} and {PORT} picks.
      const fillInput = "goalId" in current ? (o: Record<string, string>) => goalFillInput(current.goalId, makeInput(o)).input : makeInput;
      return fillPreview(current.command, current.msfMarker, fillInput, overrides, toolPrefill(query, host?.os ?? null, toolkit));
    }
    if (current?.type !== "recent") return null;
    // A recent entry's commands as it logged them, already filled: shown with any known secret masked, copied as run.
    const text = loggedLines(current.entry).join("\n");
    const shown = withoutSecrets(text, secrets, MASK);
    const ranOn = current.entry.ranOn;
    const cmd: FilledCommand = {
      ...commandText({ id: current.entry.id, title: current.entry.title, text, runFrom: ranOn === null || machines?.includes(ranOn) ? "attacker" : "target" }),
      shown, secret: shown !== text,
    };
    const input = makeInput({});
    return { cmd, input, tokens: [], auto: autoFill([], input) };
  }, [current, host, makeInput, query, overrides, toolkit, secrets, machines]);

  useEffect(() => searchRef.current?.focus(), []);
  useEffect(() => {
    if (current) document.getElementById(`palette-${current.type}-${current.id}`)?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const focusToken = useCallback((t: string) => fieldEls.current.get(t)?.focus(), []);
  const focusCred = useCallback(() => credRef.current?.focus(), []);
  const guard = useCommandCopy({ to: copyTo({ d, host }), focusToken, focusCred });
  // Moving to another row ends a held-back copy: coming back to the first one holds it back again.
  const { reset: resetGuard } = guard;
  const currentKey = current ? `${current.type}-${current.id}` : "";
  useEffect(() => resetGuard(), [currentKey, resetGuard]);

  const run = async (log: boolean) => {
    setStatus(undefined);
    if (current?.type === "action") {
      // Lock and clear locks the app, which closes the palette with it.
      onClose({ handOff: true });
      actions[current.id]?.();
      return;
    }
    if (current?.type === "item") {
      void navigate(current.item.kind === "host" ? `/e/${engagementId}/h/${current.item.id}` : `/e/${engagementId}/s/${current.item.kind === "credential" ? "credentials" : "log"}`);
      onClose();
      return;
    }
    if ((current?.type === "manual" || current?.type === "more") && !referencesReachable) {
      onClose();
      return;
    }
    if (current?.type === "manual") {
      // Inside the Manual a move replaces its one history entry, so Esc still leaves the Manual.
      void navigate(manualSearchPath(current.noteId, query, current.anchor, undefined, refBase), { replace: location.pathname.startsWith(`${refBase}/manual`) });
      // The Manual focuses the match itself: focus does not go back to where the palette opened.
      onClose({ handOff: true });
      return;
    }
    if (current?.type === "more") {
      if (engagementId) useLastEngagementStore.setState({ engagementId, hostId: host?.id ?? null });
      void navigate(`${refBase}/arsenal?q=${encodeURIComponent(query.trim())}`);
      onClose();
      return;
    }
    if (current?.type === "generator") {
      // Generators live in Payloads: its drawer opens on this one (on /payloads the Workbench switches to it).
      onClose();
      // Generator hits come from GENERATORS, whose ids are Payloads generator ids.
      usePayloadsStore.getState().show(current.id as GeneratorId);
      return;
    }
    if (!filled || (current?.type !== "command" && current?.type !== "recent")) return;
    try {
      // Held back for an unfilled token: the field has focus and the hint says why. Nothing is copied, logged or closed.
      if ((await guard.copy(filled.cmd, { log })) === "guarded") return;
      onClose();
    } catch (e) {
      reportError(e);
      setStatus(RavenError.from(e).message);
    }
  };

  const suggestCtx: SuggestContext = { engagement: d.engagement, hosts: d.hosts, services: d.services, credentials: d.credentials, host, toolkit };

  // Tab goes to the first field still empty. With every value filled there is nothing to jump to: Tab moves on as usual,
  // to the host picker. Only tokens that have a field count (a credential's USER and PASS have none once it is picked).
  const firstUnfilled = (): HTMLInputElement | undefined => {
    const t = filled?.tokens.find((n) => filled.auto[n]?.unresolved && !overrides[n] && fieldEls.current.has(n));
    return t ? fieldEls.current.get(t) : undefined;
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setSelected(Math.max(0, Math.min(results.length - 1, index + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Tab" && !e.shiftKey && firstUnfilled()) {
      e.preventDefault();
      // The dialog's focus trap would otherwise see Tab leave its last field and loop back to the top.
      e.stopPropagation();
      firstUnfilled()?.focus();
    } else if (e.key === "ArrowRight" && e.currentTarget.selectionStart === e.currentTarget.value.length && current?.type !== "item" && current?.type !== "more" && current?.type !== "manual" && current?.type !== "action") {
      // Goes in: a card opens in the Arsenal drawer, a command at its block, or alone when it has no card; a lookup
      // command opens its note at its row (the answer card); a recent entry opens in the log. Never a no-op.
      if (!current) return;
      e.preventDefault();
      if (current.type === "recent") {
        // The host's own log tab in the workspace shell (design §2.7), else the engagement's log, the entry open.
        const to = host && WORKSPACE_SHELL
          ? openInLog(engagementId, host.id, current.entry.id)
          : { to: `/e/${engagementId}/s/log`, state: { openEntry: current.entry.id } satisfies EditArrival };
        void navigate(to.to, { state: to.state });
        onClose({ handOff: true });
        return;
      }
      if (current.type === "command" && "lookup" in current) {
        if (!referencesReachable) {
          onClose();
          return;
        }
        // Inside the Manual a move replaces its one history entry, so Esc still leaves the Manual.
        void navigate(manualSearchPath(current.lookup.noteId, query, current.lookup.anchor, current.lookup.row, refBase), { replace: location.pathname.startsWith(`${refBase}/manual`) });
        // The answer card focuses its first command: focus does not go back to where the palette opened.
        onClose({ handOff: true });
        return;
      }
      if (current.type === "generator") {
        void run(false);
        return;
      }
      if (current.type === "card") useArsenalStore.getState().openCard(current.id);
      else if (current.command.cardId) useArsenalStore.getState().openCard(current.command.cardId, current.command.id);
      else useArsenalStore.getState().openSolo(current.command);
      onClose();
    }
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (engagementId && isHostPickKey(e)) {
      e.preventDefault();
      pickerRef.current?.open();
      return;
    }
    if (engagementId && isCredPickKey(e)) {
      e.preventDefault();
      credRef.current?.open();
      return;
    }
    // Enter on the host chip chooses a host, never copies (the chip stops it; this is a backstop).
    if (e.key !== "Enter" || e.nativeEvent.isComposing || (e.target instanceof HTMLElement && e.target.getAttribute("aria-haspopup") === "listbox")) return;
    e.preventDefault();
    void run(matches(SHORTCUTS.copyAndLog, e));
  };

  // The copy guard put focus on the credential chip: Enter there copies anyway (the chip would open its list).
  const onKeyCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !filled || !guard.hint || guard.forKey !== copyKey(filled.cmd)) return;
    if (!(e.target instanceof HTMLElement && e.target.getAttribute("aria-label")?.startsWith("Fill with credential"))) return;
    e.preventDefault();
    e.stopPropagation();
    void run(matches(SHORTCUTS.copyAndLog, e));
  };

  return (
    <div className="palette__panel" onKeyDown={onKey} onKeyDownCapture={onKeyCapture}>
      {/* The chrome bar field's first row, where the field was, so its text doesn't move (design §6.3, Search row). */}
      <div role="search" aria-label="Search" className="palette__search">
        <span aria-hidden="true" className="palette__search-icon"><MagnifyingGlass size={16} /></span>
        <input
          ref={searchRef}
          type="text"
          aria-label="Search"
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={current ? `palette-${current.type}-${current.id}` : undefined}
          placeholder={PALETTE_PLACEHOLDER}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={onSearchKey}
          className="palette__input"
        />
        <Kbd variant="inline" aria-hidden="true">Esc</Kbd>
      </div>
      {/* What clips a fill field's suggestion list (TokenInput): it scrolls past the window's height. */}
      <div data-popup-bounds="" className="palette__body">
        {engagementId && (
          <div className="palette__chips">
            <HostChip
              ref={pickerRef} hosts={d.hosts} loadError={d.hostsError} value={host?.id ?? null} onChange={pickHost} align="start" className="palette__chip"
              {...(remembered && d.engagement ? { engagementName: d.engagement.name } : {})}
            />
            <CredChip
              ref={credRef} credentials={d.credentials ?? []} attempts={d.attempts ?? []} hostId={host?.id ?? null} value={cred}
              onPick={(id) => useCredPickStore.getState().set(credOwnerId, id)} className="palette__chip"
            />
          </div>
        )}
        <div className="palette__results">
          {/* One line for an empty list; with notes imported it says the Manual was searched too. */}
          {results.length === 0 && (typed || !opening) && (
            <p className="palette__empty">
              {notes.length > 0 && query.trim().length > 0 ? "Nothing matches, the Manual included" : "Nothing matches"}
            </p>
          )}
          <ResultList
            id="palette-results" label="Results" groups={rowGroups} selected={index}
            onActivate={(_, i) => {
              setSelected(i);
              searchRef.current?.focus();
            }}
          />
        </div>
        {filled && (
          <CommandPreview
            filled={filled} hasCred={cred !== null} hostKey={host?.id ?? null} suggest={suggestCtx} os={host?.os === "linux" || host?.os === "windows" ? host.os : null}
            overrides={overrides} onOverrides={setOverrides}
            fieldRef={(t, el) => (el ? fieldEls.current.set(t, el) : fieldEls.current.delete(t))}
          />
        )}
        {guard.hint && filled && guard.forKey === copyKey(filled.cmd) && <p role="status" className="palette__notice">{guard.hint}</p>}
        {status && <p role="alert" className="palette__notice">{status}</p>}
      </div>
    </div>
  );
}

/** Where the panel drops from: the chrome bar's search field (`data-palette-anchor`), measured in the viewport. */
interface Anchor { top: number; right: number; width: number }

function useAnchor(open: boolean): Anchor | null {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const field = document.querySelector<HTMLElement>("[data-palette-anchor]");
      if (!field) return setAnchor(null);
      const r = field.getBoundingClientRect();
      setAnchor({ top: r.top, right: document.documentElement.clientWidth - r.right, width: r.width });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  return anchor;
}

/** ⌘K: search commands, generators, cards and this engagement, and copy the filled command. Mounted while unlocked. */
export function Palette() {
  const { isOpen, hostId: openedFor, returnFocus, handOff, close } = usePaletteStore();
  const scope = useFillScope();
  const engagementId = scope.engagementId;
  const hostId = openedFor ?? scope.hostId;

  // Give focus back to what had it (Radix does too when it can; this covers an element it can't restore).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !isOpen && !handOff) returnFocus?.focus();
    wasOpen.current = isOpen;
  }, [isOpen, returnFocus, handOff]);

  const anchor = useAnchor(isOpen);
  // The panel takes the field's top and right edges, as wide as it but never under 560 (design §6.3, Panel). With no
  // chrome bar in view it opens centred near the top, at 560.
  const place = anchor
    ? ({ "--palette-top": `${anchor.top}px`, "--palette-right": `${anchor.right}px`, "--palette-field-w": `${anchor.width}px` } as CSSProperties)
    : undefined;

  return (
    <Dialog
      bare open={isOpen} onOpenChange={(o) => !o && close()} title="Search"
      className={cx("palette", anchor ? "palette--dropped" : "palette--centred")}
      {...(place ? { style: place } : {})}
      onCloseAutoFocus={(e) => {
        if (usePaletteStore.getState().handOff) e.preventDefault();
      }}
    >
      {/* No header: the field says what it is and Esc closes. Always rendered: the dialog mounts it on open and
          unmounts it once its close animation ends, so the whole panel fades out. */}
      <PaletteBody engagementId={engagementId} hostId={hostId} remembered={scope.remembered} onClose={close} />
    </Dialog>
  );
}
