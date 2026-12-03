import type { Finding } from "../../types/findings";
import type { Host } from "../../types/host";
import type { LogEntry } from "../../types/log";
import type { Note } from "../../types/notes";
import { sortFindingsBySeverity } from "../findings/index";
import { pageOf } from "../tabs/index";

/**
 * The Explorer's tree (design §1.4): the engagement at the root, its Log and Notes under it, then each host as a folder
 * of its own Log, Notes and Findings, and the findings inside Findings. Services are not listed; they stay on the host
 * page.
 */

/** What every row has: where it sits and what it shows. */
interface NodeBase {
  /** Unique in the tree, and stable while the item exists: it keys the row and its open state. */
  id: string;
  /** 0 the engagement, 1 its items and the hosts, 2 a host's items, 3 the findings inside Findings. */
  depth: number;
  label: string;
  /** The page this row stands for (`selectionKey`): it is selected while that page's tab is active. Null: none. */
  selects: string | null;
}

/** One row of the tree, by kind: a host's own items carry its id, the engagement's carry null. */
export type TreeNode =
  | (NodeBase & { kind: "engagement"; children: TreeNode[] })
  | (NodeBase & { kind: "log" | "notes"; hostId: string | null })
  | (NodeBase & { kind: "host"; hostId: string; children: TreeNode[] })
  | (NodeBase & { kind: "findings"; hostId: string; count: number; children: TreeNode[] })
  | (NodeBase & { kind: "finding"; hostId: string; findingId: string });

export type TreeNodeKind = TreeNode["kind"];

/** A folder's rows (the engagement, a host, Findings), or undefined for a leaf. */
export function childrenOf(node: TreeNode): TreeNode[] | undefined {
  return "children" in node ? node.children : undefined;
}

/** What a row calls its host: the name as the caller shows it (the Explorer shortens it), else the IP, else the id. */
export type HostNamer = (host: Host) => string;

export interface TreeInput {
  engagementId: string;
  engagementName: string;
  hosts: readonly Host[];
  notes: readonly Note[];
  log: readonly LogEntry[];
  findings: readonly Finding[];
  nameOf: HostNamer;
}

export const engagementNodeId = (engagementId: string) => `e:${engagementId}`;
export const hostNodeId = (hostId: string) => `h:${hostId}`;
export const findingsNodeId = (hostId: string) => `h:${hostId}:findings`;

/**
 * The whole tree, folded or not. A host lists only the items it has: Log once an entry is linked to it, Notes once its
 * note has text, Findings once a finding is linked to it. The engagement's own Log and Notes are always there.
 */
export function explorerTree({ engagementId, engagementName, hosts, notes, log, findings, nameOf }: TreeInput): TreeNode {
  const written = new Set(notes.filter((n) => n.hostId && n.body.trim() !== "").map((n) => n.hostId));
  const logged = new Set(log.flatMap((e) => e.hostIds));
  const sorted = sortFindingsBySeverity([...findings]);

  const hostNode = (h: Host): TreeNode => {
    const own = sorted.filter((f) => f.hostIds.includes(h.id));
    const children: TreeNode[] = [];
    if (logged.has(h.id)) children.push({ id: `h:${h.id}:log`, kind: "log", depth: 2, label: "Log", hostId: h.id, selects: `log:${h.id}` });
    if (written.has(h.id))
      children.push({ id: `h:${h.id}:notes`, kind: "notes", depth: 2, label: "Notes", hostId: h.id, selects: `notes:${h.id}` });
    if (own.length > 0)
      children.push({
        id: findingsNodeId(h.id),
        kind: "findings",
        depth: 2,
        label: "Findings",
        hostId: h.id,
        count: own.length,
        selects: null,
        children: own.map((f) => ({
          id: `h:${h.id}:f:${f.id}`,
          kind: "finding",
          depth: 3,
          label: f.title,
          hostId: h.id,
          findingId: f.id,
          selects: `finding:${f.id}`,
        })),
      });
    return {
      id: hostNodeId(h.id),
      kind: "host",
      depth: 1,
      label: nameOf(h) || h.ip || h.id,
      hostId: h.id,
      selects: `host:${h.id}`,
      children,
    };
  };

  return {
    id: engagementNodeId(engagementId),
    kind: "engagement",
    depth: 0,
    label: engagementName,
    selects: "board",
    children: [
      { id: "log", kind: "log", depth: 1, label: "Log", hostId: null, selects: "log" },
      { id: "notes", kind: "notes", depth: 1, label: "Notes", hostId: null, selects: "notes" },
      ...hosts.map(hostNode),
    ],
  };
}

/** Whether a folder starts open: the engagement and a host's Findings do, a host doesn't (design §1.4, the artboards). */
export function openByDefault(node: TreeNode): boolean {
  return node.kind !== "host";
}

/** One row as the tree shows it: its node, its parent's id, and whether it is a folder that is open. */
export interface VisibleRow {
  node: TreeNode;
  parentId: string | null;
  open: boolean;
}

/** The rows on screen, top to bottom: a folded folder's rows are left out. */
export function visibleRows(root: TreeNode, isOpen: (node: TreeNode) => boolean): VisibleRow[] {
  const out: VisibleRow[] = [];
  const walk = (node: TreeNode, parentId: string | null) => {
    const children = childrenOf(node);
    const open = children !== undefined && isOpen(node);
    out.push({ node, parentId, open });
    if (open) for (const c of children!) walk(c, node.id);
  };
  walk(root, null);
  return out;
}

/**
 * The row key of the page a route shows (`TreeNode.selects`), or null for a page no row stands for (a section other than
 * the Board and the Log, a reference page, the log entry tab). The Log's `?host=` is a host's log.
 */
export function selectionKey(engagementId: string, route: string): string | null {
  const page = pageOf(engagementId, route);
  if (!page) return null;
  switch (page.kind) {
    case "section": {
      if (page.section === "board") return "board";
      if (page.section !== "log") return null;
      const q = route.indexOf("?");
      const host = q === -1 ? null : new URLSearchParams(route.slice(q + 1).split("#")[0]).get("host");
      return host ? `log:${host}` : "log";
    }
    case "host":
      return `host:${page.hostId}`;
    case "notes":
      return page.hostId ? `notes:${page.hostId}` : "notes";
    case "finding":
      return `finding:${page.findingId}`;
    default:
      return null;
  }
}

/**
 * The folders to open so every row selected by `key` shows, as VS Code's Explorer reveals the active file: each row's
 * ancestors, outermost first. Null when no row stands for it (yet: its data may still be loading).
 */
export function revealPath(root: TreeNode, key: string): string[] | null {
  const found: string[] = [];
  let any = false;
  const walk = (node: TreeNode, ancestors: string[]) => {
    if (node.selects === key) {
      any = true;
      for (const a of ancestors) if (!found.includes(a)) found.push(a);
    }
    for (const c of childrenOf(node) ?? []) walk(c, [...ancestors, node.id]);
  };
  walk(root, []);
  return any ? found : null;
}

/**
 * The route a row opens, the inverse of `selectionKey`: a host's page, the engagement's or a host's log (`?host=`), a
 * note, a finding. Null for a row with no page of its own (the engagement and a Findings folder only fold).
 */
export function pageRoute(engagementId: string, node: TreeNode): string | null {
  const base = `/e/${engagementId}`;
  const id = encodeURIComponent;
  switch (node.kind) {
    case "host":
      return `${base}/h/${id(node.hostId)}`;
    case "log":
      return node.hostId ? `${base}/s/log?host=${id(node.hostId)}` : `${base}/s/log`;
    case "notes":
      return node.hostId ? `${base}/notes/${id(node.hostId)}` : `${base}/notes`;
    case "finding":
      return `${base}/f/${id(node.findingId)}`;
    case "engagement":
    case "findings":
      return null;
  }
}

/**
 * Type-ahead (the WAI-ARIA tree pattern, VS Code's Explorer): the index of the next visible row whose label starts with
 * `typed`, case aside, searching on from the focused row `at` and wrapping round; null when none does. A first
 * character, or the same one typed again ("ww"), starts after the focused row, so repeating it steps through the
 * matches; a longer prefix ("we") may stay on the focused row.
 */
export function typeAhead(rows: readonly VisibleRow[], at: number, typed: string): number | null {
  const text = typed.toLowerCase();
  const repeated = [...text].every((c) => c === text[0]);
  const prefix = repeated ? text[0]! : text;
  const from = repeated ? at + 1 : at;
  for (let i = 0; i < rows.length; i++) {
    const n = (from + i) % rows.length;
    if (rows[n]!.node.label.toLowerCase().startsWith(prefix)) return n;
  }
  return null;
}

/**
 * The host a new note, finding or log entry from the Add menu goes on (design §1.4, §3.5 question 17): the Target host,
 * or none (the engagement) while the engagement row is selected (`selected` is "board", `selectionKey`) or no host is
 * Target.
 */
export function addMenuHost(selected: string | null, target: string | null): string | null {
  return selected === "board" ? null : target;
}
