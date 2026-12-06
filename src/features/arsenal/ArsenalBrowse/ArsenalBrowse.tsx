import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { examList } from "../../../engines/exam";
import { searchArsenal, type ArsenalHit } from "../../../engines/library/arsenalSearch";
import { allCategories, categoryLabel, categoryOf } from "../../../engines/library/categories";
import { useLibrary } from "../../../engines/library/store";
import type { CardMeta, LibraryCommand } from "../../../engines/library/types";
import { cx } from "../../../lib/cx";
import { shortHostName } from "../../../lib/hostName";
import { isDialogOpen, isTypingTarget, useEscapeBack, useKeydown } from "../../../lib/keys";
import { WORKSPACE_SHELL } from "../../../lib/shell";
import { Button, Disclosure, labelClass, usePageShortcuts, type Hint } from "../../../ui/index";
import { useCredPickStore } from "../../checklist/credPick";
import { useFillBase } from "../../commands/fillData";
import { jumpBehavior, useOutlineSpy } from "../../manual/ManualOutline/ManualOutline";
import { GENERATORS } from "../../palette/generators";
import { useReferenceBase } from "../../workspace/referenceBase";
import { ArsenalTree, hitKey, type TreeCategory } from "../ArsenalTree/ArsenalTree";
import { browseList } from "../browseList";
import { CardOutline, type CardOutlineEntry } from "../CardOutline/CardOutline";
import { CARD_ALSO_ID, CardView, CommandPane, useCardCommands } from "../CardView/CardView";
import { CredChip, isCredPickKey } from "../CredChip/CredChip";
import type { CredChipHandle } from "../CredChip/CredChip";
import { HostChip, isHostPickKey } from "../HostChip/HostChip";
import type { HostChipHandle } from "../HostChip/HostChip";
import { ResultList } from "../ResultList/ResultList";
import type { ResultGroup, ResultRow } from "../ResultList/ResultList";
import { SearchBar } from "../SearchBar/SearchBar";
import { useArsenalStore } from "../useArsenalStore";
import { useFillScope, useLastEngagementStore } from "../useFillScope";
import "./ArsenalBrowse.scss";

type Row = ResultRow & { hit: ArsenalHit };
type Kind = "card" | "command" | "generator";
type Pick = { kind: Kind; id: string };

/** A search hit: a command shows its tool at the right, a card or generator its kind. */
const hitRow = (hit: ArsenalHit): Row => ({
  hit, id: `browse-${hit.type}-${hit.id}`, title: hit.title,
  tag: hit.type === "command" ? hit.command.tool : hit.type,
  mono: hit.type === "command",
  // The rail is narrow: the tool goes under the title instead of eating its width.
  stack: hit.type === "command",
});
const sameHit = (h: ArsenalHit, p: Pick | null): boolean => p !== null && h.type === p.kind && h.id === p.id;
const hitCategory = (h: ArsenalHit, cards: CardMeta[]): string =>
  h.type === "card" ? h.card.category : h.type === "generator" ? h.category : categoryOf(h.command, cards);
/**
 * Where a pick reads outside a search: a card's command has no row of its own in the tree, so it reads in its card, at
 * that command (as ⌘K opens it). Anything else reads as itself.
 */
const inCard = (p: Pick | null, commands: LibraryCommand[]): { pick: Pick | null; blockId: string | null } => {
  const cardId = p?.kind === "command" ? commands.find((c) => c.id === p.id)?.cardId : undefined;
  return p && cardId ? { pick: { kind: "card", id: cardId }, blockId: p.id } : { pick: p, blockId: null };
};
const SEARCH_ID = "arsenal-search";
const READING_ID = "arsenal-reading";

/** The Arsenal's keys, listed under the Shortcuts button (design spec §5.4: no hint line). */
const hintsFor = (searching: boolean, engagement: boolean): Hint[] => [
  { keys: "/", label: "search", priority: 1 },
  { keys: "↑↓", label: "move", priority: 1 },
  { keys: "→", label: "open", priority: 1 },
  { keys: "←", label: "back", priority: 1 },
  { keys: "↵", label: "copy command", priority: 1 },
  ...(engagement && !WORKSPACE_SHELL ? [{ keys: "⌥H", label: "host", priority: 1 }] : []),
  ...(engagement ? [{ keys: "⌥C", label: "credential", priority: 1 }] : []),
  { keys: "Esc", label: searching ? "clear search" : "back", priority: 1 },
];
const HINTS = {
  browse: hintsFor(false, false), search: hintsFor(true, false),
  browseFill: hintsFor(false, true), searchFill: hintsFor(true, true),
};

/**
 * The Arsenal (design spec §5.4), on the Manual's skeleton: the library rail (a search over the category tree, which a
 * search turns into the hit list), the open item under the Fills row, and "On this card" (from 1100px of page; narrower,
 * a disclosure at the top of the card). It opens on the card the opener asked for (at its command, when one was named),
 * else where you stopped. Fills for Target in the workspace shell; on the old shell's full page, for the host picked here.
 */
export function ArsenalBrowse() {
  const lib = useLibrary();
  const [params] = useSearchParams();
  const [query, setQuery] = useState(() => params.get("q") ?? "");
  const { engagementId, hostId, pending: scopePending } = useFillScope();
  const setHostId = (id: string | null) => useLastEngagementStore.setState({ engagementId: engagementId || null, hostId: id });
  const { d, host, cred, credOwnerId, examReady, exam } = useFillBase(engagementId, hostId);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const hostRef = useRef<HostChipHandle>(null);
  const credRef = useRef<CredChipHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);

  const [selected, setSelected] = useState<Pick | null>(() => {
    const { cardId, lastRead } = useArsenalStore.getState();
    return cardId ? { kind: "card", id: cardId } : inCard(lastRead, lib.commands).pick;
  });
  // The command the opener named (⌘K on a card's command), else the card's command last read: read once, as the tab mounts.
  const [blockId, setBlockId] = useState(() => {
    const { cardId, blockId: at, lastRead } = useArsenalStore.getState();
    if (at) useArsenalStore.setState({ blockId: null });
    return cardId ? at : inCard(lastRead, lib.commands).blockId;
  });
  /** The open category; undefined follows the item on screen. */
  const [openCategory, setOpenCategory] = useState<string | null | undefined>(undefined);

  const showsHostChip = !WORKSPACE_SHELL && !!engagementId;
  useKeydown((e) => {
    if (e.defaultPrevented || isDialogOpen()) return;
    if (showsHostChip && isHostPickKey(e)) {
      e.preventDefault();
      hostRef.current?.open();
    } else if (engagementId && isCredPickKey(e)) {
      e.preventDefault();
      credRef.current?.open();
    } else if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target)) {
      e.preventDefault();
      searchRef.current?.focus();
    }
  });

  // A list under the exam rules: what they leave (until the engagement's kind is known, no command that needs a verdict).
  const { cards, library } = useMemo(() => {
    const all = lib.commands;
    return {
      library: examList(all, exam).shown,
      cards: lib.cards.filter((c) => {
        // A card whose every command the exam rules hide has nothing to show.
        const cmds = all.filter((x) => x.cardId === c.id);
        return cmds.length === 0 || examList(cmds, exam).shown.length > 0;
      }),
    };
  }, [exam, lib]);
  const tree = useMemo<TreeCategory[]>(() => {
    const out: TreeCategory[] = [];
    for (const c of allCategories(cards)) {
      const sections = browseList(c, library, cards, GENERATORS);
      if (sections.length === 0) continue;
      out.push({
        id: c, label: categoryLabel(c),
        items: sections.filter((s) => s.heading === null).flatMap((s) => s.rows),
        // The card-less commands, every tool's, under one "Other tools" (each shows its tool).
        other: sections.filter((s) => s.heading !== null).flatMap((s) => s.rows),
      });
    }
    return out;
  }, [cards, library]);
  const groups = useMemo(
    () => (query.trim() !== "" ? searchArsenal(query, { library: lib.commands, cards: lib.cards, generators: GENERATORS, exam }) : []),
    [query, exam, lib],
  );
  const searching = query.trim() !== "";

  const resultGroups: ResultGroup<Row>[] = groups.map((g) => ({ key: g.category, label: g.label, rows: g.hits.map(hitRow) }));
  const rows = resultGroups.flatMap((g) => g.rows);
  const found = rows.findIndex((r) => sameHit(r.hit, selected));
  const index = found >= 0 ? found : 0;
  const leaves = tree.flatMap((c) => [...c.items, ...c.other]);
  // What the card column shows: the hit picked (the first while searching), else the item picked, else the first.
  const open = searching ? (rows[index]?.hit ?? null) : (leaves.find((h) => sameHit(h, selected)) ?? leaves[0] ?? null);
  const treeOpen = openCategory === undefined ? (open && !searching ? hitCategory(open, lib.cards) : (tree[0]?.id ?? null)) : openCategory;

  const pick = (hit: ArsenalHit) => {
    const next = { kind: hit.type, id: hit.id };
    setSelected(next);
    setBlockId(null);
    useArsenalStore.setState({ lastRead: next, ...(hit.type === "card" ? { cardId: hit.id } : {}) });
  };
  const clearSearch = () => {
    // The category of what was open stays open in the tree.
    if (open) setOpenCategory(hitCategory(open, lib.cards));
    // A card's command picked in the search goes on reading in its card, at that command.
    const at = inCard(selected, lib.commands);
    if (at.blockId) {
      setSelected(at.pick);
      setBlockId(at.blockId);
    }
    setQuery("");
  };
  // Esc clears a typed search first; registered before the leave-Esc, which then sees it handled.
  useKeydown((e) => {
    if (e.key !== "Escape" || e.defaultPrevented || isDialogOpen() || query === "") return;
    e.preventDefault();
    clearSearch();
  });
  // Back to wherever full screen was opened from, not always home.
  useEscapeBack();
  const fromCard = (cardId: string) => {
    const card = cards.find((c) => c.id === cardId);
    if (!card) return;
    setQuery("");
    setOpenCategory(card.category);
    pick({ type: "card", id: card.id, title: card.title, card });
  };

  // A generator lives in Payloads: opening it goes there (Esc there comes back here).
  const navigate = useNavigate();
  const refBase = useReferenceBase();
  const payloadsPath = (id: string) => `${refBase}/payloads?generator=${encodeURIComponent(id)}`;
  const activate = (hit: ArsenalHit) => {
    if (hit.type === "generator") return void navigate(payloadsPath(hit.id));
    pick(hit);
  };
  const focusReading = () => {
    if (open?.type === "generator") void navigate(payloadsPath(open.id));
    else (paneRef.current?.querySelector<HTMLElement>("[data-block]") ?? paneRef.current)?.focus();
  };
  /** The rail's place: the hit list while searching, else the tree's row in the Tab order. */
  const focusRail = () => (searching ? listRef.current : treeRef.current?.querySelector<HTMLElement>('[tabindex="0"]'))?.focus();
  const modified = (e: ReactKeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing;

  const onSearchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (modified(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusRail();
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      focusReading();
    }
  };
  const onListKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (modified(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (e.key === "ArrowUp" && index === 0) return void searchRef.current?.focus();
      const next = rows[Math.max(0, Math.min(rows.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) pick(next.hit);
      requestAnimationFrame(() => listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }));
    } else if (e.key === "ArrowRight" || e.key === "Enter") {
      e.preventDefault();
      focusReading();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      searchRef.current?.focus();
    }
  };
  const onReadingKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (modified(e) || e.defaultPrevented || isTypingTarget(e.target) || e.key !== "ArrowLeft") return;
    e.preventDefault();
    focusRail();
  };

  // "On this card": the card's commands the exam rules leave, then "Also in Raven" when it has any.
  const cardId = open?.type === "card" ? open.id : "";
  const { commands: cardCommands, also: cardAlso } = useCardCommands(cardId);
  const outline = useMemo<CardOutlineEntry[]>(() => {
    if (!cardId) return [];
    const entries = examList(cardCommands, exam).shown.map((c, i) => ({ id: `block-${c.id}`, number: String(i + 1), title: c.title }));
    return examList(cardAlso, exam).shown.length > 0 ? [...entries, { id: CARD_ALSO_ID, number: "", title: "Also in Raven" }] : entries;
  }, [cardId, cardCommands, cardAlso, exam]);
  const spy = useOutlineSpy(paneRef, cardId, outline.map((o) => o.id));
  const pickEntry = (i: number) => {
    const el = spy.jump(i, jumpBehavior());
    (el?.matches("[data-block]") ? el : el?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
  };
  const [outlineOpen, setOutlineOpen] = useState(false);

  const focusCred = () => credRef.current?.focus();
  const reading = (() => {
    if (!open) return null;
    const common = { engagementId, hostId, overrides, onOverrides: setOverrides, focusCred, autoFocus: false, onOpenCard: fromCard };
    if (open.type === "generator") {
      return (
        <article aria-label={open.title} className="arsenal-browse__generator">
          <h2 className="arsenal-browse__title">{open.title}</h2>
          <p className="arsenal-browse__note">This generator is in Payloads, with the reverse shells and SQL injection.</p>
          <Link to={payloadsPath(open.id)} className="arsenal-browse__link">Open in Payloads ↵</Link>
        </article>
      );
    }
    if (open.type === "card") {
      return (
        <>
          {outline.length > 0 && (
            <div className="arsenal-browse__inline-outline">
              <Disclosure label="On this card" count={outline.length} open={outlineOpen} onOpenChange={setOutlineOpen}>
                <nav aria-label="On this card" className="arsenal-browse__inline-outline-nav">
                  <CardOutline entries={outline} current={spy.current} onPick={pickEntry} />
                </nav>
              </Disclosure>
            </div>
          )}
          <CardView key={open.id} cardId={open.id} contents={false} focusBlockId={blockId} {...common} />
        </>
      );
    }
    const c = open.command;
    const card = c.cardId ? cards.find((k) => k.id === c.cardId) : undefined;
    return (
      <article aria-label={c.title} className="arsenal-browse__article">
        <header className="arsenal-browse__article-header">
          <h2 className="arsenal-browse__title">{c.title}</h2>
          <p className="arsenal-browse__where"><span className="arsenal-browse__tool">{c.tool}</span><span>{categoryLabel(categoryOf(c, cards))}</span></p>
        </header>
        <CommandPane key={c.id} commands={[c]} {...common} />
        {card && (
          <div className="arsenal-browse__actions">
            <Button size="sm" onClick={() => fromCard(card.id)}>From card {card.title}</Button>
          </div>
        )}
      </article>
    );
  })();

  usePageShortcuts("Arsenal", engagementId ? (searching ? HINTS.searchFill : HINTS.browseFill) : searching ? HINTS.search : HINTS.browse);

  return (
    <main aria-label="Arsenal" data-arsenal-browse="" data-hint-surface="" className="raven-page arsenal-browse">
      <div className="arsenal-browse__body">
        <nav aria-label="Library" className="arsenal-browse__rail">
          <SearchBar
            label="Search the Arsenal" id={SEARCH_ID} inputRef={searchRef} placeholder="Search cards and commands" trailing={null}
            value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onSearchKey}
          />
          {searching ? (
            <div className="arsenal-browse__results">
              {examReady && rows.length === 0 && <p className="arsenal-browse__empty">Nothing matches</p>}
              <ResultList
                id="arsenal-results" label="Arsenal results" groups={resultGroups} selected={index}
                onActivate={(r) => {
                  activate(r.hit);
                  listRef.current?.focus();
                }}
                listRef={listRef}
                listProps={{ tabIndex: 0, onKeyDown: onListKey, "aria-activedescendant": rows[index]?.id }}
              />
            </div>
          ) : (
            <ArsenalTree
              treeRef={treeRef} categories={tree} open={treeOpen} onOpenChange={setOpenCategory}
              selected={open ? hitKey(open) : null} onPick={pick} onActivate={activate} onRead={focusReading}
            />
          )}
        </nav>
        <div className="arsenal-browse__column">
          {/* The Fills row: what the commands fill for; kept above the scroll so it never moves. */}
          <div data-fills-row="" className="arsenal-browse__fills">
            {WORKSPACE_SHELL ? (
              // Target fills the card; change it in the chrome bar. Nothing here picks another host.
              <>
                <span className="arsenal-browse__fills-label">Fills for</span>
                {host ? (
                  <>
                    <span title={host.name} className="arsenal-browse__host">{shortHostName(host.name)}</span>
                    <span className="arsenal-browse__host-ip">{host.ip ?? ""}</span>
                  </>
                ) : (
                  <span className="arsenal-browse__fills-label">No host</span>
                )}
              </>
            ) : engagementId ? (
              <>
                <HostChip
                  ref={hostRef} align="start" hosts={d.hosts} loadError={d.hostsError} value={host?.id ?? null} className="arsenal-browse__host-chip"
                  onChange={(id) => {
                    setHostId(id);
                    setOverrides({});
                  }}
                />
                <span className="arsenal-browse__host-ip">{host?.ip ?? ""}</span>
              </>
            ) : (
              !scopePending && <span className="arsenal-browse__fills-label">No active engagement</span>
            )}
            {engagementId && (
              <CredChip
                ref={credRef} align="start" credentials={d.credentials ?? []} attempts={d.attempts ?? []} hostId={host?.id ?? null} value={cred}
                onPick={(id) => useCredPickStore.getState().set(credOwnerId, id)} className="arsenal-browse__cred"
              />
            )}
          </div>
          <section
            id={READING_ID} ref={paneRef} tabIndex={-1} aria-label="Reading" onKeyDown={onReadingKey}
            className="arsenal-browse__pane"
          >
            {reading}
          </section>
        </div>
        <aside aria-label="Outline" className="arsenal-browse__aside">
          {outline.length > 0 && (
            <>
              {/* Sticky, so the label never scrolls away while the aside follows a long card. */}
              <h2 data-outline-head="" className={cx(labelClass, "arsenal-browse__aside-head")}>On this card</h2>
              <nav aria-label="On this card" className="arsenal-browse__aside-nav">
                <CardOutline entries={outline} current={spy.current} onPick={pickEntry} follow />
              </nav>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
