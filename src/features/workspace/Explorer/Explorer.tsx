import { FileMagnifyingGlass, ListBullets, ListMagnifyingGlass, NotePencil, Plus, type Icon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useNavigate } from "react-router";
import {
  explorerTree,
  openByDefault,
  revealPath,
  selectionKey,
  visibleRows,
  type TreeNode,
  type VisibleRow,
} from "../../../engines/explorer/index";
import { cx } from "../../../lib/cx";
import { shortHostLabel } from "../../../lib/hostName";
import type { Host } from "../../../types/host";
import { Chip, Collapse, DisclosureCaret, IconButton, labelClass } from "../../../ui/index";
import { useEngagement } from "../../engagements/queries";
import { sectionPath } from "../../engagements/sections/sections";
import { useFindings } from "../../findings/queries";
import { COLUMN_LABELS } from "../../hosts/columns";
import { HostGlyph } from "../../hosts/HostGlyph/HostGlyph";
import { useHosts } from "../../hosts/queries";
import { useLog } from "../../log/queries";
import { useNotes } from "../../notes/queries";
import { useExplorerStore } from "../useExplorerStore";
import { useRoute } from "../useRoute";
import { useTargetStore } from "../useTargetStore";
import "./Explorer.scss";

const NO_HOSTS: Host[] = [];
const NONE: never[] = [];

/** The rail's icons for the items (design §1.2, §1.4). */
const ITEM_ICONS: Partial<Record<TreeNode["kind"], Icon>> = {
  log: ListBullets,
  notes: NotePencil,
  findings: ListMagnifyingGlass,
  finding: FileMagnifyingGlass,
};

/** What a row hands to its subtree: the tree's state and what its rows do. */
interface TreeContext {
  hostsById: ReadonlyMap<string, Host>;
  isOpen: (node: TreeNode) => boolean;
  selected: string | null;
  tabStop: string;
  onRow: (node: TreeNode) => void;
  onCaret: (node: TreeNode) => void;
  onFocusRow: (id: string) => void;
}

/** A host row's name, as a screen reader hears it: name first, then IP, stage and access, not the glyph that leads. */
function hostName(host: Host, short: string): string {
  return [short, host.ip, COLUMN_LABELS[host.boardColumn], host.access !== "none" && `${host.access} access`]
    .filter(Boolean)
    .join(", ");
}

function accessibleName(node: TreeNode, host: Host | undefined): string {
  if (node.kind === "host" && host) return hostName(host, node.label);
  if (node.kind === "findings") return `Findings, ${node.count ?? 0}`;
  return node.label;
}

/** One tree item: its row, then (a folder, open) its rows in a group. Indent guides run down every row under a host. */
function TreeItem({ node, ctx, firstHost = false }: { node: TreeNode; ctx: TreeContext; firstHost?: boolean }) {
  const folder = node.children !== undefined;
  const open = folder && ctx.isOpen(node);
  const host = node.kind === "host" && node.hostId ? ctx.hostsById.get(node.hostId) : undefined;
  const selected = node.selects !== null && node.selects === ctx.selected;
  const ItemIcon = ITEM_ICONS[node.kind];
  const title = node.kind === "finding" ? node.label : node.kind === "host" ? host?.name : undefined;

  const onCaret = (e: MouseEvent) => {
    // The caret only folds: the row's own click (opening its page) doesn't follow.
    e.stopPropagation();
    ctx.onCaret(node);
  };

  return (
    <div
      role="treeitem"
      className={cx("explorer__item", firstHost && "explorer__item--first-host")}
      data-node={node.id}
      aria-label={accessibleName(node, host)}
      aria-expanded={folder ? open : undefined}
      aria-selected={node.selects !== null ? selected : undefined}
      tabIndex={ctx.tabStop === node.id ? 0 : -1}
      onFocus={(e) => {
        if (e.target === e.currentTarget) ctx.onFocusRow(node.id);
      }}
    >
      <div
        className={cx("explorer__row", `explorer__row--${node.kind}`)}
        data-depth={node.depth}
        data-selected={selected || undefined}
        title={title}
        onClick={() => ctx.onRow(node)}
      >
        {Array.from({ length: Math.max(0, node.depth - 1) }, (_, i) => (
          <span key={i} aria-hidden className={`explorer__guide explorer__guide--${i + 1}`} />
        ))}
        <span className="explorer__caret" aria-hidden onClick={folder ? onCaret : undefined}>
          {folder && <DisclosureCaret open={open} />}
        </span>
        {node.kind === "host" && host ? (
          <>
            <span className="explorer__glyph">
              <HostGlyph column={host.boardColumn} />
            </span>
            <span className="explorer__host">
              <span className="explorer__host-line">
                <span className="explorer__label">{node.label}</span>
                {host.access !== "none" && (
                  <Chip variant="accent" size="sm">
                    {host.access}
                  </Chip>
                )}
              </span>
              {host.ip && <span className="explorer__ip">{host.ip}</span>}
            </span>
          </>
        ) : (
          <>
            {ItemIcon && <ItemIcon size={16} aria-hidden className="explorer__icon" />}
            <span className="explorer__label">{node.label}</span>
            {node.count !== undefined && <span className="explorer__count">{node.count}</span>}
          </>
        )}
      </div>
      {folder && (
        <Collapse open={open}>
          <div role="group" className="explorer__group">
            {node.children!.map((c) => (
              <TreeItem key={c.id} node={c} ctx={ctx} firstHost={c.kind === "host" && c === node.children!.find((x) => x.kind === "host")} />
            ))}
          </div>
        </Collapse>
      )}
    </div>
  );
}

/**
 * The Explorer (design §1.4): a tree of the engagement, its Log and Notes, then each host as a folder of its own Log,
 * Notes and Findings. The row whose tab is active is selected (the Board selects the engagement); selection never
 * follows the mouse or the keyboard's focus. A row opens its page by its route, so a page already open has its tab
 * focused, never a second one; a caret only folds. Opening a page reveals its row, as VS Code's Explorer does. The keys
 * are the WAI-ARIA tree's: Up and Down move, Right opens or steps in, Left folds or steps out, Home and End, Enter or
 * Space opens.
 */
export function Explorer({ engagementId }: { engagementId: string }) {
  const navigate = useNavigate();
  const route = useRoute();
  const engagementName = useEngagement(engagementId).data?.name ?? "";
  const hosts = useHosts(engagementId).data ?? NO_HOSTS;
  const notes = useNotes(engagementId).data ?? NONE;
  const log = useLog(engagementId).data ?? NONE;
  const findings = useFindings(engagementId).data ?? NONE;
  const folders = useExplorerStore((s) => s.folders);
  const setAddingHost = useExplorerStore((s) => s.setAddingHost);

  const root = useMemo(
    () => explorerTree({ engagementId, engagementName, hosts, notes, log, findings, nameOf: shortHostLabel }),
    [engagementId, engagementName, hosts, notes, log, findings],
  );
  const hostsById = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  const isOpen = useMemo(() => (node: TreeNode) => folders[node.id] ?? openByDefault(node), [folders]);
  const rows = useMemo(() => visibleRows(root, isOpen), [root, isOpen]);
  const selected = selectionKey(engagementId, route);

  // Opening a page reveals its row: its folders open, once per page, so a fold by hand afterwards holds.
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (!selected || revealed.current === selected) return;
    const path = revealPath(root, selected);
    if (!path) return;
    revealed.current = selected;
    useExplorerStore.getState().openFolders(path);
  }, [selected, root]);

  // The keyboard's place in the tree (roving tabindex): the row last focused while it shows, else the selected row.
  const [focusId, setFocusId] = useState<string | null>(null);
  const shown = (id: string | null) => id !== null && rows.some((r) => r.node.id === id);
  const tabStop =
    (shown(focusId) ? focusId : rows.find((r) => r.node.selects !== null && r.node.selects === selected)?.node.id) ?? root.id;

  const treeRef = useRef<HTMLDivElement>(null);
  const focusRow = (id: string) => {
    setFocusId(id);
    treeRef.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)?.focus();
  };

  const setFolder = (node: TreeNode, open: boolean) => useExplorerStore.getState().setFolder(node.id, open);
  const toggle = (node: TreeNode) => setFolder(node, !isOpen(node));

  const openPage = (node: TreeNode) => {
    const base = `/e/${engagementId}`;
    switch (node.kind) {
      case "host":
        useTargetStore.getState().pick(engagementId, node.hostId!);
        return void navigate(`${base}/h/${encodeURIComponent(node.hostId!)}`);
      case "log": {
        const path = sectionPath(engagementId, "log");
        return void navigate(node.hostId ? `${path}?host=${encodeURIComponent(node.hostId)}` : path);
      }
      case "notes":
        return void navigate(node.hostId ? `${base}/notes/${encodeURIComponent(node.hostId)}` : `${base}/notes`);
      case "finding":
        return void navigate(`${base}/f/${encodeURIComponent(node.findingId!)}`);
      default:
        // The engagement row and the Findings folder have no page of their own: they fold, like a caret.
        return toggle(node);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const at = rows.findIndex((r) => r.node.id === tabStop);
    const row: VisibleRow | undefined = rows[at];
    if (!row || e.metaKey || e.ctrlKey || e.altKey) return;
    const folder = row.node.children !== undefined;
    const go = (to: VisibleRow | undefined) => to && focusRow(to.node.id);
    switch (e.key) {
      case "ArrowDown":
        go(rows[at + 1]);
        break;
      case "ArrowUp":
        go(rows[at - 1]);
        break;
      case "Home":
        go(rows[0]);
        break;
      case "End":
        go(rows[rows.length - 1]);
        break;
      case "ArrowRight":
        if (folder && !row.open) setFolder(row.node, true);
        else if (folder && row.node.children!.length > 0) go(rows[at + 1]);
        break;
      case "ArrowLeft":
        if (folder && row.open) setFolder(row.node, false);
        else if (row.parentId) focusRow(row.parentId);
        break;
      case "Enter":
      case " ":
        openPage(row.node);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const ctx: TreeContext = {
    hostsById,
    isOpen,
    selected,
    tabStop,
    onRow: openPage,
    onCaret: toggle,
    onFocusRow: setFocusId,
  };

  return (
    <aside aria-label="Explorer" className="explorer">
      <div className="explorer__header">
        <h2 className={labelClass}>Explorer</h2>
        <IconButton icon={Plus} label="Add" onClick={() => setAddingHost(true)} />
      </div>
      <div ref={treeRef} role="tree" aria-label="Engagement" className="explorer__tree" onKeyDown={onKeyDown}>
        <TreeItem node={root} ctx={ctx} />
      </div>
    </aside>
  );
}
