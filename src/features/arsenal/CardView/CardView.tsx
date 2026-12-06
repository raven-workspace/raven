import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { examList } from "../../../engines/exam";
import { categoryLabel } from "../../../engines/library/categories";
import { useLibrary, useToolkit } from "../../../engines/library/store";
import type { CardMeta, LibraryCommand } from "../../../engines/library/types";
import { isTypingTarget } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { reportError } from "../../../lib/lockSignal";
import { useFontsLoaded } from "../../../lib/useFontsLoaded";
import { api } from "../../../lib/api";
import { cx } from "../../../lib/cx";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { Button, Disclosure, IconButton } from "../../../ui/index";
import { fillLibraryCommand } from "../../commands/filledCommand";
import { CommandList } from "../../checklist/CommandList/CommandList";
import { useFillBase } from "../../commands/fillData";
import type { SuggestContext } from "../../palette/suggest";
import { shortHostName } from "../../../lib/hostName";
import { WikiText } from "../WikiText/WikiText";
import { FillBar } from "../FillBar/FillBar";
import { autoFill, tokensOf, tokenUses } from "../fillTokens";
import { RavenError } from "../../../types/errors";
import "./CardView.scss";

const COPY_BUTTON = 'button[aria-label^="Copy command"]';
/** A block's Send to terminal button: only where there is a terminal panel (the workspace shell). */
const SEND_BUTTON = 'button[aria-label^="Send to terminal"]';
const CRED_CHIP = '[aria-label^="Fill with credential"]';
const FILL_VALUES = '[aria-label="Fill values"]';

/**
 * Fill chips plus filled blocks for a list of commands. `engagementId` and `hostId` decide what fills; the exam rules
 * of that engagement hide banned commands. Edits to a chip are `overrides` for every command shown. The credential
 * chip lives in the surface's header: `focusCred` is where the copy guard sends focus when a command needs one.
 *
 * Keys, with focus in the pane: `j`/`k` move between blocks, `c` (or Enter on a block) copies the focused one
 * through the copy guard, and ⌘↵ sends it to the terminal where the block has Send to terminal (design spec §2.2).
 * `focusBlockId` scrolls to a block and outlines it until the next keypress.
 */
export function CommandPane({ commands, also = [], engagementId, hostId, overrides, onOverrides, focusCred: focusCredChip, focusBlockId = null, contents = false, numbered = false, autoFocus = true, onOpenCard }: {
  commands: LibraryCommand[]; also?: LibraryCommand[]; engagementId: string; hostId: string | null;
  /** Chip edits, owned by the screen so they can be dropped when the host changes. */
  overrides: Record<string, string>; onOverrides: (next: Record<string, string>) => void;
  focusCred?: () => void;
  focusBlockId?: string | null;
  /** Shows the sticky strip of block titles (a card, not one command). */
  contents?: boolean;
  /**
   * A card's layout (design spec §5.4): the fill fields in a panel, the commands numbered, "Also in Raven" over a rule
   * (its wrapper is `#card-also`, for "On this card").
   */
  numbered?: boolean;
  /** Take focus on mount so j/k/c work at once (off where focus belongs to a list beside the pane). */
  autoFocus?: boolean;
  /** Opens a card a `[[link]]` in a note points at; without it, links show as plain text. */
  onOpenCard?: (cardId: string) => void;
}) {
  const { d, host, cred, makeInput, exam } = useFillBase(engagementId, hostId);
  const { toolkit } = useToolkit();
  const fieldEls = useRef(new Map<string, HTMLInputElement>());
  const root = useRef<HTMLDivElement>(null);
  // The block whose copy was held back (focus went to a fill field or the credential chip): Enter there copies it anyway.
  const waitingBlock = useRef<string | null>(null);
  const focusToken = useCallback((t: string) => fieldEls.current.get(t)?.focus(), []);
  const hostName = host ? shortHostName(host.name) : null;
  const blockEl = (id: string) => document.getElementById(`block-${id}`);

  // A list under the exam rules (until the engagement's kind is known, no command that needs a verdict).
  const main = examList(commands, exam);
  const extra = examList(also, exam);
  const input = useMemo(() => makeInput(overrides), [makeInput, overrides]);
  const templates = [...main.shown, ...extra.shown].map((c) => c.template);
  const tokens = tokensOf(templates);
  const auto = autoFill(tokens, makeInput({}));
  const uses = numbered ? tokenUses(main.shown.map((c) => c.template)) : {};
  const suggestCtx: SuggestContext = { engagement: d.engagement, hosts: d.hosts, services: d.services, credentials: d.credentials, host, toolkit };

  // The outline of the block the card opened at, until the next keypress.
  const [seenFocus, setSeenFocus] = useState(focusBlockId);
  const [marked, setMarked] = useState(focusBlockId);
  if (seenFocus !== focusBlockId) {
    setSeenFocus(focusBlockId);
    setMarked(focusBlockId);
  }
  const shownIds = main.shown.map((c) => c.id).join(",");
  const scrolledTo = useRef<string | null>(null);
  const didAutoFocus = useRef(false);
  useEffect(() => {
    // The pane takes focus so j/k/c work at once; a block to open at takes it instead (once its block is on screen).
    if (!focusBlockId) {
      // Once, when the first block shows: later changes (exam rules, a re-import) must not pull focus back from a field.
      if (autoFocus && shownIds !== "" && !didAutoFocus.current) {
        didAutoFocus.current = true;
        root.current?.focus({ preventScroll: true });
      }
      return;
    }
    const el = scrolledTo.current === focusBlockId ? null : blockEl(focusBlockId);
    if (!el) return;
    scrolledTo.current = focusBlockId;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: "start" });
  }, [focusBlockId, shownIds, autoFocus]);

  // The strip highlights the block in view while scrolling.
  const [inView, setInView] = useState<string | null>(null);
  useEffect(() => {
    if (!contents || typeof IntersectionObserver === "undefined") return;
    const ids = shownIds.split(",").filter(Boolean);
    const seen = new Set<string>();
    // Measure against the pane that scrolls (not the window), so a block under the strip counts as out of view.
    let pane: HTMLElement | null = document.getElementById(`block-${ids[0]}`)?.parentElement ?? null;
    while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.blockId ?? "";
          if (e.isIntersecting) seen.add(id);
          else seen.delete(id);
        }
        setInView((prev) => ids.find((id) => seen.has(id)) ?? prev);
      },
      { root: pane, rootMargin: "-40px 0px -60% 0px" },
    );
    for (const id of ids) {
      const el = document.getElementById(`block-${id}`);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [contents, shownIds]);

  // A held-back copy that sent focus to the credential chip: a second Enter or c on the chip copies anyway.
  // (A fill field is handled in `onKeyDown`, after its suggestion list has had the key.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const id = waitingBlock.current;
      if (!id || (e.key !== "Enter" && e.key !== "c") || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (!(e.target instanceof HTMLElement && e.target.closest(CRED_CHIP))) return;
      e.preventDefault();
      e.stopPropagation();
      waitingBlock.current = null;
      blockEl(id)?.querySelector<HTMLElement>(COPY_BUTTON)?.click();
    };
    const onFocus = (e: FocusEvent) => {
      if (!(e.target instanceof HTMLElement && e.target.closest(`${CRED_CHIP},${FILL_VALUES}`))) waitingBlock.current = null;
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("focusin", onFocus);
    };
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    setMarked(null);
    // Enter in a fill field the copy guard sent focus to: copy that block anyway (a picked suggestion kept the key).
    const waiting = waitingBlock.current;
    if (waiting && e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.nativeEvent.isComposing && !e.defaultPrevented
      && e.target instanceof HTMLElement && e.target.closest(FILL_VALUES)) {
      e.preventDefault();
      waitingBlock.current = null;
      blockEl(waiting)?.querySelector<HTMLElement>(COPY_BUTTON)?.click();
      return;
    }
    const cur = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-block]") : null;
    // ⌘↵ from a block j/k or opening a command focused (outside the command box, whose own handler takes it from
    // inside): its Send to terminal button.
    if (cur && !e.defaultPrevented && !e.nativeEvent.isComposing && !isTypingTarget(e.target) && matches(SHORTCUTS.sendToTerminal, e.nativeEvent)) {
      const send = cur.querySelector<HTMLElement>(SEND_BUTTON);
      if (send) {
        e.preventDefault();
        send.click();
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing || e.defaultPrevented || isTypingTarget(e.target)) return;
    if (e.key === "j" || e.key === "k") {
      // The folded "Also in Raven" blocks are not in the page, so they are not reachable.
      const blocks = [...(root.current?.querySelectorAll<HTMLElement>("[data-block]") ?? [])];
      const at = cur ? blocks.indexOf(cur) : -1;
      const next = blocks[e.key === "j" ? Math.min(blocks.length - 1, at + 1) : Math.max(0, at - 1)];
      if (!next) return;
      e.preventDefault();
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: "nearest" });
    } else if (cur && (e.key === "c" || (e.key === "Enter" && e.target === cur))) {
      e.preventDefault();
      cur.querySelector<HTMLElement>(COPY_BUTTON)?.click();
    }
  };

  const [alsoOpen, setAlsoOpen] = useState(false);

  // Keep the current entry visible in a strip that scrolls sideways.
  const stripRow = useRef<HTMLDivElement>(null);
  const fontsLoaded = useFontsLoaded();
  /** Where this last scrolled the strip to, and for which entry. */
  const stripPlaced = useRef<{ id: string; left: number } | null>(null);
  useEffect(() => {
    const row = stripRow.current;
    const el = inView ? row?.querySelector<HTMLElement>(`[data-for="${inView}"]`) : null;
    if (!row || !el || !inView) return;
    const hidden = el.offsetLeft < row.scrollLeft || el.offsetLeft + el.offsetWidth > row.scrollLeft + row.clientWidth;
    // A web font swapped in late (font-display: swap) moves the labels: a strip still where this put it lines up again.
    const placed = stripPlaced.current;
    const ours = placed !== null && placed.id === inView && placed.left === row.scrollLeft;
    if (!hidden && !ours) return;
    row.scrollLeft = el.offsetLeft - 8;
    stripPlaced.current = { id: inView, left: row.scrollLeft };
  }, [inView, fontsLoaded]);

  // The strip hides its scrollbar (an overlay one sat over the labels); a faded edge says there is more that way.
  const [edges, setEdges] = useState({ start: false, end: false });
  const measureStrip = useCallback(() => {
    const r = stripRow.current;
    if (!r) return;
    const start = r.scrollLeft > 1;
    const end = r.scrollLeft + r.clientWidth < r.scrollWidth - 1;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);
  const hasStrip = !!contents && main.shown.length > 1;
  useEffect(() => {
    const r = stripRow.current;
    if (!hasStrip || !r) return;
    measureStrip();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measureStrip);
    ro.observe(r);
    return () => ro.disconnect();
  }, [hasStrip, measureStrip]);
  const overflowing = edges.start || edges.end;
  const scrollStrip = (dir: -1 | 1) => {
    const r = stripRow.current;
    r?.scrollBy?.({ left: dir * Math.max(120, r.clientWidth * 0.75), behavior: "smooth" });
  };
  const fade = edges.start || edges.end
    ? `linear-gradient(to right, ${edges.start ? "transparent 0, #000 32px" : "#000 0"}, ${edges.end ? "#000 calc(100% - 32px), transparent 100%" : "#000 100%"})`
    : undefined;

  const jump = (id: string) => {
    setInView(id);
    const el = blockEl(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };

  /** `number`: the command's number on a card ("" in "Also in Raven"); undefined outside a card. */
  const block = (c: LibraryCommand, msf: Set<string>, number?: string) => (
    <div
      key={c.id} id={`block-${c.id}`} data-block="" data-block-id={c.id} tabIndex={-1}
      // The ring stands 6px clear of the block as an outline: outlines take no room, so the block never widens its column,
      // and 6px plus the 1px line stays inside the reading pane's 8px left padding (which clips sideways).
      className={cx("command-pane__block", marked === c.id && "command-pane__block--marked")}
    >
      <CommandList
        commands={[fillLibraryCommand(c, input, msf.has(c.id))]} hostName={hostName} hideDcNote strongTitles
        {...(number !== undefined ? { number } : {})}
        focusToken={(t) => {
          waitingBlock.current = c.id;
          focusToken(t);
        }}
        focusCred={() => {
          waitingBlock.current = c.id;
          focusCredChip?.();
        }}
      />
      {c.why && <p className={cx("command-pane__note", number !== undefined && "command-pane__note--numbered")}><WikiText text={c.why} onOpenCard={onOpenCard} /></p>}
    </div>
  );

  return (
    <div ref={root} tabIndex={-1} onKeyDown={onKeyDown} className={cx("command-pane", numbered && "command-pane--card")}>
      {hasStrip && (
        // Even padding above and below: the labels and the scroll arrows share the strip's middle.
        <nav
          aria-label="On this card"
          className={cx("command-pane__strip", overflowing && "command-pane__strip--overflowing")}
        >
          {overflowing && <IconButton icon={CaretLeft} label="Earlier blocks" disabled={!edges.start} onClick={() => scrollStrip(-1)} />}
          <div
            ref={stripRow} data-scroll-x="" onScroll={measureStrip} style={fade ? { maskImage: fade, WebkitMaskImage: fade } : undefined}
            className="command-pane__strip-row"
          >
            {main.shown.map((c) => (
              <button
                key={c.id} type="button" data-for={c.id} title={c.title} onClick={() => jump(c.id)} aria-current={inView === c.id ? "location" : undefined}
                className="command-pane__strip-item"
              >
                {c.title}
              </button>
            ))}
          </div>
          {overflowing && <IconButton icon={CaretRight} label="Later blocks" disabled={!edges.end} onClick={() => scrollStrip(1)} />}
        </nav>
      )}
      <FillBar
        tokens={tokens} hasCred={cred !== null} auto={auto} overrides={overrides} onOverrides={onOverrides} suggest={suggestCtx}
        os={host?.os === "linux" || host?.os === "windows" ? host.os : null} panel={numbered} uses={uses}
        fieldRef={(t, el) => (el ? fieldEls.current.set(t, el) : fieldEls.current.delete(t))}
      />
      <div className="command-pane__blocks">{main.shown.map((c, i) => block(c, main.msfMarker, numbered ? String(i + 1) : undefined))}</div>
      {main.shown.length === 0 && commands.length > 0 && <p className="command-pane__note">Nothing here is allowed in this exam.</p>}
      {extra.shown.length > 0 && (
        <div id={numbered ? CARD_ALSO_ID : undefined} className={cx(numbered && "command-pane__also")}>
          <Disclosure label="Also in Raven" count={extra.shown.length} open={alsoOpen} onOpenChange={setAlsoOpen}>
            <div className="command-pane__blocks command-pane__blocks--also">{extra.shown.map((c) => block(c, extra.msfMarker, numbered ? "" : undefined))}</div>
          </Disclosure>
        </div>
      )}
    </div>
  );
}

/** The wrapper of a card's "Also in Raven", which "On this card" lists last. */
export const CARD_ALSO_ID = "card-also";

/** A card's own commands and the "Also in Raven" ones (built-in commands for the same goals), before the exam rules. */
export function useCardCommands(cardId: string): { card: CardMeta | undefined; commands: LibraryCommand[]; also: LibraryCommand[] } {
  const library = useLibrary();
  const card = library.cards.find((c) => c.id === cardId);
  const commands = useMemo(() => library.commands.filter((c) => c.cardId === cardId), [cardId, library]);
  const also = useMemo(() => {
    const goals = new Set(commands.flatMap((c) => c.goals));
    const ids = new Set(commands.map((c) => c.id));
    return library.commands.filter((c) => (c.source === "raven" || c.source === "oscp-notes") && !ids.has(c.id) && c.goals.some((g) => goals.has(g)));
  }, [commands, library]);
  return { card, commands, also };
}

const OS_NAME: Record<CardMeta["os"], string> = { linux: "Linux", windows: "Windows", any: "Any OS" };

/**
 * One Field-Manual card (design spec §5.4): its title with Open in Obsidian at the right, then category, OS and how many
 * commands; the fill fields in a panel; the numbered commands in vault order, filled for the host; "Also in Raven".
 * `contents`: the strip of block names at the top (the drawer's); the Arsenal tab lists them in "On this card" instead.
 */
export function CardView({ cardId, engagementId, hostId, overrides, onOverrides, focusCred, focusBlockId = null, autoFocus = true, contents = true, onOpenCard }: {
  cardId: string; engagementId: string; hostId: string | null; overrides: Record<string, string>; onOverrides: (next: Record<string, string>) => void;
  focusCred?: () => void;
  /** The block to open at: scrolled into view and outlined until the next keypress. */
  focusBlockId?: string | null;
  autoFocus?: boolean;
  contents?: boolean;
  onOpenCard?: (cardId: string) => void;
}) {
  const { card, commands, also } = useCardCommands(cardId);
  const { exam } = useFillBase(engagementId, hostId);
  const [obsidianError, setObsidianError] = useState<string>();

  if (!card) return <p className="card-view__missing">That card is not in the library.</p>;
  const shown = examList(commands, exam).shown.length;
  const openInObsidian = () => {
    setObsidianError(undefined);
    api.openObsidian(card.file).catch((e: unknown) => {
      reportError(e);
      setObsidianError(RavenError.from(e).message);
    });
  };
  return (
    <article className="card-view" aria-label={card.title}>
      <header className="card-view__header">
        <div className="card-view__heading">
          <h2 className="card-view__title">{card.title}</h2>
          <p className="card-view__where">
            <span>{categoryLabel(card.category)}</span>
            <span aria-hidden="true">·</span>
            <span>{OS_NAME[card.os]}</span>
            <span aria-hidden="true">·</span>
            <span>{shown === 1 ? "1 command" : `${shown} commands`}</span>
          </p>
        </div>
        <Button size="sm" onClick={openInObsidian}>Open in Obsidian</Button>
        {obsidianError && <p role="alert" className="card-view__error">{obsidianError}</p>}
      </header>
      <CommandPane
        key={cardId} commands={commands} also={also} engagementId={engagementId} hostId={hostId} overrides={overrides} onOverrides={onOverrides}
        focusCred={focusCred} focusBlockId={focusBlockId} autoFocus={autoFocus} onOpenCard={onOpenCard} contents={contents} numbered
      />
    </article>
  );
}
