import { describe, expect, it } from "vitest";
import { closeTab, dropTabs, hostLogRoute, hostOfRoute, LOG_ENTRY_KEY, logEntryRoute, newFindingRoute, pageOf, parseStored, routeKey, storedForm, visit, type EditorTab } from "../../engines/tabs";

const E = "e1";
const open = (...routes: string[]) => routes.reduce<readonly EditorTab[]>((tabs, r) => visit(E, tabs, r), []);
const keys = (tabs: readonly EditorTab[]) => tabs.map((t) => t.key);

describe("editor tab pages", () => {
  it("maps each route of the engagement to its page", () => {
    expect(pageOf(E, "/e/e1")).toEqual({ kind: "section", section: "board" });
    expect(pageOf(E, "/e/e1/s/log")).toEqual({ kind: "section", section: "log" });
    expect(pageOf(E, "/e/e1/h/h1")).toEqual({ kind: "host", hostId: "h1" });
    expect(pageOf(E, "/e/e1/f/f1")).toEqual({ kind: "finding", findingId: "f1" });
    expect(pageOf(E, "/e/e1/notes")).toEqual({ kind: "notes", hostId: null });
    expect(pageOf(E, "/e/e1/notes/h1")).toEqual({ kind: "notes", hostId: "h1" });
    expect(pageOf(E, "/e/e1/arsenal?q=nmap")).toEqual({ kind: "reference", page: "arsenal" });
    expect(pageOf(E, "/e/e1/payloads?generator=sql")).toEqual({ kind: "reference", page: "payloads" });
    expect(pageOf(E, "/e/e1/manual/tools%2Fnmap#scan")).toEqual({ kind: "reference", page: "manual" });
    expect(pageOf(E, "/e/e1/log-entry")).toEqual({ kind: "log-entry" });
    expect(pageOf(E, "/e/e1/log/h1")).toEqual({ kind: "log", hostId: "h1" });
  });

  it("knows no route outside the engagement or its pages", () => {
    expect(pageOf(E, "/")).toBeNull();
    expect(pageOf(E, "/arsenal")).toBeNull();
    expect(pageOf(E, "/e/e2/h/h1")).toBeNull();
    expect(pageOf(E, "/e/e10")).toBeNull();
    expect(pageOf(E, "/e/e1/h")).toBeNull();
    expect(pageOf(E, "/e/e1/h/h1/extra")).toBeNull();
    expect(pageOf(E, "/e/e1/arsenal/x")).toBeNull();
    expect(pageOf(E, "/e/e1/log-entry/x")).toBeNull();
    expect(pageOf(E, "/e/e1/log")).toBeNull();
    expect(pageOf(E, "/e/e1/log/h1/x")).toBeNull();
    expect(pageOf(E, "/e/e1/elsewhere")).toBeNull();
    expect(pageOf(E, "/e/e1/h/%E0%A4%A")).toBeNull();
  });

  it("gives one key per page, whatever the route's search, hash or Manual note", () => {
    expect(routeKey(E, "/e/e1/manual/a")).toBe(routeKey(E, "/e/e1/manual/b?q=x"));
    expect(routeKey(E, "/e/e1/h/h1")).toBe(routeKey(E, "/e/e1/h/h1#x"));
    expect(routeKey(E, "/e/e1/notes/h1")).not.toBe(routeKey(E, "/e/e1/h/h1"));
    expect(routeKey(E, "/e/e1/notes")).not.toBe(routeKey(E, "/e/e1/notes/h1"));
    expect(routeKey(E, logEntryRoute(E))).toBe(LOG_ENTRY_KEY);
  });

  it("opens one log entry tab, at the end, and focuses it in place after that", () => {
    const tabs = open("/e/e1/h/h1", "/e/e1/log-entry", "/e/e1/h/h2", "/e/e1/log-entry");
    expect(keys(tabs)).toEqual(["h:h1", LOG_ENTRY_KEY, "h:h2"]);
    expect(hostOfRoute(E, "/e/e1/log-entry")).toBeNull();
  });

  it("opens a host's log in its own tab, keyed per host, beside the engagement's (design §2.7)", () => {
    expect(hostLogRoute(E, "h1")).toBe("/e/e1/log/h1");
    expect(hostLogRoute(E, "a/b")).toBe("/e/e1/log/a%2Fb");
    expect(pageOf(E, hostLogRoute(E, "a/b"))).toEqual({ kind: "log", hostId: "a/b" });
    const tabs = open("/e/e1/s/log", hostLogRoute(E, "h1"), hostLogRoute(E, "h2"), hostLogRoute(E, "h1"), "/e/e1/s/log?host=h2");
    // Never a duplicate (§2.1): each host's log once, the engagement's once, whatever its Host filter.
    expect(keys(tabs)).toEqual(["s:log", "log:h1", "log:h2"]);
    expect(routeKey(E, hostLogRoute(E, "h1"))).not.toBe(routeKey(E, "/e/e1/h/h1"));
    expect(routeKey(E, hostLogRoute(E, "h1"))).not.toBe(routeKey(E, "/e/e1/notes/h1"));
  });

  it("opens a new finding's tab per host and one for the engagement (the Explorer's Add menu, design §5.1)", () => {
    expect(newFindingRoute(E, "h1")).toBe("/e/e1/new-finding/h1");
    expect(newFindingRoute(E, null)).toBe("/e/e1/new-finding");
    expect(pageOf(E, "/e/e1/new-finding/h1")).toEqual({ kind: "new-finding", hostId: "h1" });
    expect(pageOf(E, "/e/e1/new-finding")).toEqual({ kind: "new-finding", hostId: null });
    expect(pageOf(E, "/e/e1/new-finding/h1/x")).toBeNull();
    const tabs = open(newFindingRoute(E, "h1"), newFindingRoute(E, null), newFindingRoute(E, "h2"), newFindingRoute(E, "h1"));
    expect(keys(tabs)).toEqual(["new-finding:h1", "new-finding", "new-finding:h2"]);
    // The host is already Target when it opens: the tab doesn't move Target.
    expect(hostOfRoute(E, "/e/e1/new-finding/h1")).toBeNull();
  });
});

describe("opening tabs", () => {
  it("opens each new page in a new tab at the end", () => {
    expect(keys(open("/e/e1", "/e/e1/h/h1", "/e/e1/notes/h1"))).toEqual(["s:board", "h:h1", "notes:h1"]);
  });

  it("never opens a page twice: its tab is focused and takes the new route", () => {
    const tabs = open("/e/e1/h/h1", "/e/e1/manual/a", "/e/e1/h/h1", "/e/e1/manual/b");
    expect(tabs).toEqual([
      { key: "h:h1", route: "/e/e1/h/h1" },
      { key: "manual", route: "/e/e1/manual/b" },
    ]);
  });

  it("leaves the list alone for a route that is no page", () => {
    const tabs = open("/e/e1/h/h1");
    expect(visit(E, tabs, "/settings")).toBe(tabs);
    expect(visit(E, tabs, "/e/e1/h/h1")).toBe(tabs);
  });
});

describe("closing tabs", () => {
  const tabs = open("/e/e1", "/e/e1/h/h1", "/e/e1/s/log");

  it("shows the tab to the right of the active one it closed", () => {
    expect(closeTab(tabs, "h:h1", "h:h1")).toEqual({ tabs: open("/e/e1", "/e/e1/s/log"), next: "/e/e1/s/log" });
  });

  it("shows the tab to the left when the last one closes", () => {
    expect(closeTab(tabs, "s:log", "s:log").next).toBe("/e/e1/h/h1");
  });

  it("stays on the active tab when another one closes", () => {
    expect(closeTab(tabs, "s:board", "h:h1")).toEqual({ tabs: open("/e/e1/h/h1", "/e/e1/s/log"), next: null });
  });

  it("has nothing to show when the only tab closes", () => {
    expect(closeTab(open("/e/e1/h/h1"), "h:h1", "h:h1")).toEqual({ tabs: [], next: null });
  });

  it("ignores a key with no tab", () => {
    expect(closeTab(tabs, "h:gone", "h:h1")).toEqual({ tabs, next: null });
  });

  it("drops the tabs of pages that are gone", () => {
    expect(keys(dropTabs(tabs, new Set(["h:h1"])))).toEqual(["s:board", "s:log"]);
    expect(dropTabs(tabs, new Set(["h:other"]))).toBe(tabs);
  });
});

describe("restoring tabs", () => {
  it("stores route ids only: pathnames, never a search or hash", () => {
    const tabs = open("/e/e1/h/h1#ports", "/e/e1/manual/tools?q=10.0.0.5", "/e/e1/arsenal?q=secret");
    const stored = JSON.parse(storedForm(tabs, "manual"));
    expect(stored).toEqual({ v: 1, tabs: ["/e/e1/h/h1", "/e/e1/manual/tools", "/e/e1/arsenal"], active: "/e/e1/manual/tools" });
  });

  it("reads the stored tabs and the active one back", () => {
    const tabs = open("/e/e1", "/e/e1/h/h1");
    expect(parseStored(E, storedForm(tabs, "h:h1"))).toEqual({ tabs, active: "/e/e1/h/h1" });
  });

  it("restores hosts' log tabs as their own tabs, each keyed to its host", () => {
    const tabs = open("/e/e1/s/log", hostLogRoute(E, "h1"), hostLogRoute(E, "h2"));
    const raw = storedForm(tabs, "log:h2");
    expect(JSON.parse(raw)).toEqual({ v: 1, tabs: ["/e/e1/s/log", "/e/e1/log/h1", "/e/e1/log/h2"], active: "/e/e1/log/h2" });
    expect(parseStored(E, raw)).toEqual({ tabs, active: "/e/e1/log/h2" });
    expect(keys(closeTab(tabs, "log:h1", "log:h2").tabs)).toEqual(["s:log", "log:h2"]);
  });

  it("drops routes of other engagements, unknown routes and duplicates", () => {
    const raw = JSON.stringify({ v: 1, tabs: ["/e/e1/h/h1", "/e/e2/h/h1", "/nowhere", 4, "/e/e1/h/h1"], active: "/e/e2/h/h1" });
    expect(parseStored(E, raw)).toEqual({ tabs: open("/e/e1/h/h1"), active: null });
  });

  it("leaves the log entry tab out: its draft is gone after a reload or unlock (owner, RAV-115)", () => {
    const tabs = open("/e/e1/h/h1", "/e/e1/s/log", logEntryRoute(E));
    expect(JSON.parse(storedForm(tabs, "h:h1"))).toEqual({ v: 1, tabs: ["/e/e1/h/h1", "/e/e1/s/log"], active: "/e/e1/h/h1" });
  });

  it("stores the tab active before the log entry tab as active, else the first tab", () => {
    const tabs = open("/e/e1/h/h1", "/e/e1/s/log", logEntryRoute(E));
    expect(JSON.parse(storedForm(tabs, LOG_ENTRY_KEY, "s:log")).active).toBe("/e/e1/s/log");
    expect(JSON.parse(storedForm(tabs, LOG_ENTRY_KEY, "h:gone")).active).toBe("/e/e1/h/h1");
    expect(JSON.parse(storedForm(tabs, LOG_ENTRY_KEY)).active).toBe("/e/e1/h/h1");
    expect(JSON.parse(storedForm(open(logEntryRoute(E)), LOG_ENTRY_KEY))).toEqual({ v: 1, tabs: [], active: null });
  });

  it("drops a stored log entry tab, showing the first tab when it was active", () => {
    const raw = JSON.stringify({ v: 1, tabs: ["/e/e1/h/h1", "/e/e1/log-entry", "/e/e1/s/log"], active: "/e/e1/log-entry" });
    expect(parseStored(E, raw)).toEqual({ tabs: open("/e/e1/h/h1", "/e/e1/s/log"), active: "/e/e1/h/h1" });
    expect(parseStored(E, JSON.stringify({ v: 1, tabs: ["/e/e1/log-entry"], active: "/e/e1/log-entry" }))).toEqual({ tabs: [], active: null });
  });

  it("gives no tabs for nothing stored or a value that doesn't parse", () => {
    for (const raw of [null, "", "{", "null", "[]", '{"tabs":"x"}']) expect(parseStored(E, raw)).toEqual({ tabs: [], active: null });
  });
});

describe("the host a page is about (Target)", () => {
  it("is the host of a host's page or a host's notes", () => {
    expect(hostOfRoute(E, "/e/e1/h/h1")).toBe("h1");
    expect(hostOfRoute(E, "/e/e1/h/h1?tab=services#p80")).toBe("h1");
    expect(hostOfRoute(E, "/e/e1/notes/h2")).toBe("h2");
  });

  it("is none on a page with no host, so Target stays where it was", () => {
    for (const route of ["/e/e1", "/e/e1/s/log?host=h1", "/e/e1/log/h1", "/e/e1/s/report", "/e/e1/f/f1", "/e/e1/notes", "/e/e1/arsenal", "/e/e2/h/h1", "/"]) {
      expect(hostOfRoute(E, route), route).toBeNull();
    }
  });
});
