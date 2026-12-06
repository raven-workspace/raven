import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { ArsenalHit } from "../../../engines/library/arsenalSearch";
import { cx } from "../../../lib/cx";
import { DisclosureCaret, labelClass } from "../../../ui/index";
import { OTHER_TOOLS } from "../browseList";
import "./ArsenalTree.scss";

/** A category of the library: its cards and generators (`items`), then its commands that belong to no card (`other`). */
export interface TreeCategory { id: string; label: string; items: ArsenalHit[]; other: ArsenalHit[] }

type Row = { kind: "category"; key: string; category: TreeCategory } | { kind: "leaf"; key: string; category: TreeCategory; hit: ArsenalHit };

/** A row's key, for focus and selection: `c:<category>` or `<type>:<id>`. */
export const hitKey = (hit: { type: string; id: string }): string => `${hit.type}:${hit.id}`;
const catKey = (id: string): string => `c:${id}`;

/**
 * The library rail's tree (design spec §5.4): the categories as rows with their counts, one open at a time; under the
 * open one its cards, then "Other tools" and the card-less commands with their tool at the right, on an indent guide.
 * The selected item has the one selected-row style. Keys, as a tree (VS Code's Explorer): ↑↓ move, and moving onto an
 * item shows it; → opens a category, then steps into it, and on an item reads it; ← goes back to the category, then
 * closes it; ↵ opens or closes a category and reads an item. Home and End go to the first and last row.
 */
export function ArsenalTree({ categories, open, onOpenChange, selected, onPick, onActivate, onRead, treeRef }: {
  categories: TreeCategory[];
  /** The open category's id. */
  open: string | null;
  onOpenChange: (id: string | null) => void;
  /** The selected item's key (`hitKey`). */
  selected: string | null;
  /** Shows an item (a click, or the arrows onto it). */
  onPick: (hit: ArsenalHit) => void;
  /** A click or ↵ on an item: shows it, or for a generator goes to Payloads. */
  onActivate: (hit: ArsenalHit) => void;
  /** → on an item: focus moves on to what it shows. */
  onRead: () => void;
  /** The tree's element (the page focuses its row in the Tab order). */
  treeRef: RefObject<HTMLDivElement | null>;
}) {
  const rows: Row[] = categories.flatMap((category) => [
    { kind: "category" as const, key: catKey(category.id), category },
    ...(category.id === open
      ? [...category.items, ...category.other].map((hit) => ({ kind: "leaf" as const, key: hitKey(hit), category, hit }))
      : []),
  ]);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const has = (k: string | null) => k !== null && rows.some((r) => r.key === k);
  // One tab stop: the row last focused, else the selected item, else the open category, else the first.
  const tabStop = [focusKey, selected, open === null ? null : catKey(open)].find(has) ?? rows[0]?.key ?? null;

  // A row moved to by key takes focus once it is in the tree.
  const pending = useRef<string | null>(null);
  useEffect(() => {
    const k = pending.current;
    if (k === null) return;
    const el = treeRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(k)}"]`);
    if (!el) return;
    pending.current = null;
    el.focus();
    el.scrollIntoView?.({ block: "nearest" });
  });
  const moveTo = (row: Row | undefined) => {
    if (!row) return;
    setFocusKey(row.key);
    pending.current = row.key;
    if (row.kind === "leaf") onPick(row.hit);
  };

  // The selected item stays in view in the rail.
  useEffect(() => {
    treeRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selected, treeRef]);

  const toggle = (c: TreeCategory) => onOpenChange(c.id === open ? null : c.id);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
    const key = (e.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key ?? tabStop;
    const at = rows.findIndex((r) => r.key === key);
    const row = rows[at];
    if (!row) return;
    const handled = (() => {
      switch (e.key) {
        case "ArrowDown": return moveTo(rows[Math.min(rows.length - 1, at + 1)]), true;
        case "ArrowUp": return moveTo(rows[Math.max(0, at - 1)]), true;
        case "Home": return moveTo(rows[0]), true;
        case "End": return moveTo(rows[rows.length - 1]), true;
        case "ArrowRight":
          if (row.kind === "leaf") onRead();
          else if (row.category.id !== open) onOpenChange(row.category.id);
          else moveTo(rows[at + 1]?.kind === "leaf" ? rows[at + 1] : undefined);
          return true;
        case "ArrowLeft":
          if (row.kind === "leaf") moveTo(rows.find((r) => r.key === catKey(row.category.id)));
          else if (row.category.id === open) onOpenChange(null);
          return true;
        case "Enter":
        case " ":
          if (row.kind === "leaf") onActivate(row.hit);
          else toggle(row.category);
          if (row.kind === "leaf" && row.hit.type !== "generator") onRead();
          return true;
        default: return false;
      }
    })();
    if (handled) e.preventDefault();
  };

  const count = (c: TreeCategory) => c.items.length + c.other.length;
  const leaf = (row: Row & { kind: "leaf" }, level: number, pos: number, size: number) => {
    const { hit } = row;
    const tool = hit.type === "command" ? hit.command.tool : null;
    return (
      <div
        key={row.key} role="treeitem" data-key={row.key} aria-level={level} aria-posinset={pos} aria-setsize={size}
        aria-selected={row.key === selected} tabIndex={row.key === tabStop ? 0 : -1} title={hit.title}
        onFocus={() => setFocusKey(row.key)}
        onClick={() => {
          setFocusKey(row.key);
          onActivate(hit);
        }}
        className={cx("arsenal-tree__row", "arsenal-tree__row--leaf", tool !== null && "arsenal-tree__row--tool")}
      >
        <span aria-hidden="true" className="arsenal-tree__guide" />
        <span className="arsenal-tree__name">{hit.title}</span>
        {tool !== null && <span className="arsenal-tree__tool">{tool}</span>}
      </div>
    );
  };

  return (
    <div
      ref={treeRef}
      role="tree" aria-label="Categories" onKeyDown={onKeyDown} className="arsenal-tree"
    >
      {categories.map((c, ci) => {
        const isOpen = c.id === open;
        const key = catKey(c.id);
        const size = count(c);
        return [
          <div
            key={key} role="treeitem" data-key={key} aria-level={1} aria-posinset={ci + 1} aria-setsize={categories.length}
            aria-expanded={isOpen} tabIndex={key === tabStop ? 0 : -1} title={c.label}
            onFocus={() => setFocusKey(key)}
            onClick={() => {
              setFocusKey(key);
              toggle(c);
            }}
            className="arsenal-tree__row arsenal-tree__row--category"
          >
            <span aria-hidden="true" className="arsenal-tree__caret"><DisclosureCaret open={isOpen} /></span>
            <span className="arsenal-tree__name">{c.label}</span>
            <span className="arsenal-tree__count">{size}</span>
          </div>,
          ...(isOpen
            ? [
                ...c.items.map((hit, i) => leaf({ kind: "leaf", key: hitKey(hit), category: c, hit }, 2, i + 1, size)),
                ...(c.other.length > 0
                  ? [
                      <div key={`${key}:other`} aria-hidden="true" className="arsenal-tree__sub">
                        <span className="arsenal-tree__guide" />
                        <span className={labelClass}>{OTHER_TOOLS}</span>
                      </div>,
                    ]
                  : []),
                ...c.other.map((hit, i) => leaf({ kind: "leaf", key: hitKey(hit), category: c, hit }, 2, c.items.length + i + 1, size)),
              ]
            : []),
        ];
      })}
    </div>
  );
}
