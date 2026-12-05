import { describe, expect, it } from "vitest";
import {
  addMenuHost,
  childrenOf,
  explorerTree,
  pageRoute,
  typeAhead,
  openByDefault,
  revealPath,
  selectionKey,
  visibleRows,
  type TreeNode,
} from "../../../engines/explorer/index";
import type { Finding } from "../../../types/findings";
import type { Host } from "../../../types/host";
import type { LogEntry } from "../../../types/log";
import type { Note } from "../../../types/notes";

const host = (id: string, name: string, ip: string | null = null) => ({ id, name, ip }) as Host;
const note = (hostId: string | null, body: string) => ({ ownerId: hostId ?? "e1", engagementId: "e1", hostId, body }) as Note;
const entry = (hostIds: string[]) => ({ hostIds }) as LogEntry;
const finding = (id: string, title: string, severity: Finding["severity"], hostIds: string[]) =>
  ({ id, title, severity, cvssScore: null, hostIds }) as unknown as Finding;

const short = (h: Host) => h.name.split(".")[0] ?? h.name;
const HOSTS = [host("h1", "forge.lab.local", "10.10.11.42"), host("h2", "web02"), host("h3", "", "192.0.2.9")];

const tree = (over: Partial<Parameters<typeof explorerTree>[0]> = {}) =>
  explorerTree({
    engagementId: "e1",
    engagementName: "OSCP exam sim 2",
    hosts: HOSTS,
    notes: [note(null, "scope"), note("h1", "admin panel"), note("h2", "  ")],
    log: [entry(["h1"]), entry([])],
    findings: [
      finding("f1", "Sudo rule allows script edit", "medium", ["h1"]),
      finding("f2", "SSRF in upload URL fetch", "high", ["h1"]),
      finding("f3", "Weak SNMP community", "low", []),
    ],
    nameOf: short,
    ...over,
  });

/** The tree as indented labels, every folder open. */
function outline(node: TreeNode): string[] {
  return visibleRows(node, () => true).map((r) => `${"  ".repeat(r.node.depth)}${r.node.label}${r.node.kind === "findings" ? ` (${r.node.count})` : ""}`);
}

describe("Explorer tree (design §1.4)", () => {
  it("the engagement, its Log and Notes, then each host with the items it has; findings by severity", () => {
    expect(outline(tree())).toEqual([
      "OSCP exam sim 2",
      "  Log",
      "  Notes",
      "  forge",
      "    Log",
      "    Notes",
      "    Findings (2)",
      "      SSRF in upload URL fetch",
      "      Sudo rule allows script edit",
      "  web02",
      "  192.0.2.9",
    ]);
  });

  it("a host with nothing logged, written or found lists no items; the engagement keeps its Log and Notes", () => {
    expect(outline(tree({ notes: [], log: [], findings: [] }))).toEqual(["OSCP exam sim 2", "  Log", "  Notes", "  forge", "  web02", "  192.0.2.9"]);
  });

  it("a finding on two hosts is listed under each", () => {
    const t = tree({ findings: [finding("f9", "Shared admin password", "high", ["h1", "h2"])] });
    expect(outline(t).filter((l) => l.includes("Shared"))).toHaveLength(2);
  });

  it("the engagement and Findings start open, hosts folded; a folded folder hides its rows", () => {
    const t = tree();
    const labels = visibleRows(t, openByDefault).map((r) => r.node.label);
    expect(labels).toEqual(["OSCP exam sim 2", "Log", "Notes", "forge", "web02", "192.0.2.9"]);
    expect(visibleRows(t, (n) => n.kind !== "engagement").map((r) => r.node.label)).toEqual(["OSCP exam sim 2"]);
  });

  it("each visible row knows its parent and whether it is an open folder", () => {
    const rows = visibleRows(tree(), () => true);
    const ssrf = rows.find((r) => r.node.kind === "finding" && r.node.findingId === "f2")!;
    expect(ssrf.parentId).toBe("h:h1:findings");
    expect(rows[0]).toMatchObject({ parentId: null, open: true });
    expect(rows.find((r) => r.node.id === "log")!.open).toBe(false);
  });
});

describe("selection follows the active tab (design §1.4)", () => {
  it("maps each page to its row: Board the engagement, a host, a note, a log, a finding", () => {
    expect(selectionKey("e1", "/e/e1")).toBe("board");
    expect(selectionKey("e1", "/e/e1/s/board")).toBe("board");
    expect(selectionKey("e1", "/e/e1/h/h1")).toBe("host:h1");
    expect(selectionKey("e1", "/e/e1/notes")).toBe("notes");
    expect(selectionKey("e1", "/e/e1/notes/h1")).toBe("notes:h1");
    expect(selectionKey("e1", "/e/e1/s/log")).toBe("log");
    // A host's log is its own tab (design §2.7); the engagement's log selects its own row whatever its Host filter.
    expect(selectionKey("e1", "/e/e1/log/h1")).toBe("log:h1");
    expect(selectionKey("e1", "/e/e1/s/log?host=h1")).toBe("log");
    expect(selectionKey("e1", "/e/e1/f/f2")).toBe("finding:f2");
  });

  it("a tab with no row selects nothing: the log entry tab, other sections, reference pages, another engagement", () => {
    for (const route of ["/e/e1/log-entry", "/e/e1/s/findings", "/e/e1/s/credentials", "/e/e1/arsenal", "/e/e2/h/h1"])
      expect(selectionKey("e1", route)).toBeNull();
  });

  it("revealing a row opens its folders, outermost first", () => {
    const t = tree();
    expect(revealPath(t, "finding:f2")).toEqual(["e:e1", "h:h1", "h:h1:findings"]);
    expect(revealPath(t, "log:h1")).toEqual(["e:e1", "h:h1"]);
    expect(revealPath(t, "host:h2")).toEqual(["e:e1"]);
    expect(revealPath(t, "board")).toEqual([]);
    expect(revealPath(t, "finding:nope")).toBeNull();
  });
});

describe("each row opens the page that selects it (design §1.4)", () => {
  it("pageRoute and selectionKey round-trip for every row with a page; the engagement and Findings open none", () => {
    const rows = visibleRows(tree(), () => true);
    const kinds = new Set<string>();
    for (const { node } of rows) {
      kinds.add(node.kind);
      const route = pageRoute("e1", node);
      if (node.kind === "engagement" || node.kind === "findings") expect(route).toBeNull();
      else expect(selectionKey("e1", route!)).toBe(node.selects);
    }
    expect([...kinds].sort()).toEqual(["engagement", "finding", "findings", "host", "log", "notes"]);
    expect(pageRoute("e1", rows.find((r) => r.node.kind === "log" && r.node.hostId)!.node)).toBe("/e/e1/log/h1");
  });

  it("childrenOf: folders have rows, leaves none", () => {
    const t = tree();
    expect(childrenOf(t)?.map((c) => c.label)).toEqual(["Log", "Notes", "forge", "web02", "192.0.2.9"]);
    expect(childrenOf(childrenOf(t)![0]!)).toBeUndefined();
  });
});

describe("type-ahead (WAI-ARIA tree pattern, VS Code's Explorer)", () => {
  const rows = visibleRows(tree(), openByDefault); // OSCP…, Log, Notes, forge, web02, 192.0.2.9

  it("moves to the next row starting with the character, wrapping round, case aside", () => {
    expect(typeAhead(rows, 0, "w")).toBe(4);
    expect(typeAhead(rows, 4, "F")).toBe(3);
    expect(typeAhead(rows, 5, "o")).toBe(0);
  });

  it("the same character again steps to the next match; a longer prefix narrows from the focused row", () => {
    expect(typeAhead(rows, 0, "n")).toBe(2);
    expect(typeAhead(rows, 1, "l")).toBe(1);
    expect(typeAhead(rows, 1, "ll")).toBe(1);
    expect(typeAhead(rows, 4, "we")).toBe(4);
    expect(typeAhead(rows, 0, "19")).toBe(5);
  });

  it("nothing matching leaves focus where it is", () => {
    expect(typeAhead(rows, 2, "z")).toBeNull();
  });
});

describe("where the Add menu puts a new note, finding or log entry (design §1.4, §3.5 question 17)", () => {
  it("on the Target host, or on the engagement while the engagement row is selected or nothing is Target", () => {
    expect(addMenuHost("host:h1", "h2")).toBe("h2");
    expect(addMenuHost(null, "h2")).toBe("h2");
    expect(addMenuHost("board", "h2")).toBeNull();
    expect(addMenuHost("log", null)).toBeNull();
  });
});
