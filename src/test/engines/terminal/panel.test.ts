import { describe, expect, it } from "vitest";
import {
  activeSession,
  clampPanelHeight,
  clampSplitWidth,
  maxSplitWidth,
  PANEL_HEIGHT,
  panesAfterClose,
  panesAfterSelect,
  pinMismatch,
  selectedAfterClose,
  sessionForTarget,
  sessionLabel,
  sessionTitle,
  SPLIT_WIDTH,
} from "../../../engines/terminal/panel";

describe("clampPanelHeight (design spec §2.3: 360 by default, 200 to 520)", () => {
  it("keeps a height inside the range, rounded to a pixel", () => {
    expect(clampPanelHeight(360)).toBe(360);
    expect(clampPanelHeight(287.6)).toBe(288);
  });

  it("holds the ends", () => {
    expect(clampPanelHeight(120)).toBe(PANEL_HEIGHT.min);
    expect(clampPanelHeight(900)).toBe(PANEL_HEIGHT.max);
  });

  it("reads anything unreadable as the default", () => {
    expect(clampPanelHeight(Number.NaN)).toBe(360);
    expect(clampPanelHeight(Number("tall"))).toBe(360);
  });
});

describe("selectedAfterClose", () => {
  const ids = ["a", "b", "c"];

  it("keeps the selected tab when another one closes", () => {
    expect(selectedAfterClose(ids, "a", "b")).toBe("a");
  });

  it("selects the tab that takes the closed one's place, or the one before it at the end", () => {
    expect(selectedAfterClose(ids, "b", "b")).toBe("c");
    expect(selectedAfterClose(ids, "c", "c")).toBe("b");
  });

  it("selects nothing once the last tab closes", () => {
    expect(selectedAfterClose(["a"], "a", "a")).toBeNull();
  });
});

describe("sessionLabel", () => {
  it("names the pinned host", () => {
    expect(sessionLabel({ hostName: "forge", shell: "/bin/zsh" })).toBe("forge");
  });

  it("names the shell for a session pinned to the engagement alone", () => {
    expect(sessionLabel({ hostName: null, shell: "/usr/bin/zsh" })).toBe("zsh");
    expect(sessionLabel({ hostName: null, shell: "" })).toBe("shell");
  });

  it("names a long-named host by its short name; sessionTitle keeps the full name for the tooltip", () => {
    const long = { hostName: "web-portal-dmz-frontend-01.dmz.zz.test", shell: "/bin/zsh" };
    expect(sessionLabel(long)).toBe("web-portal-dmz-frontend-01");
    expect(sessionTitle(long)).toBe("web-portal-dmz-frontend-01.dmz.zz.test");
    expect(sessionLabel({ hostName: "198.51.100.7", shell: "/bin/zsh" })).toBe("198.51.100.7");
    expect(sessionTitle({ hostName: null, shell: "/usr/bin/zsh" })).toBe("zsh");
  });
});

describe("clampSplitWidth (design spec §2.3, §1.7: 320 by default, the main pane keeps 480)", () => {
  it("keeps a width, rounded to a pixel, no narrower than the minimum", () => {
    expect(clampSplitWidth(320)).toBe(320);
    expect(clampSplitWidth(401.4)).toBe(401);
    expect(clampSplitWidth(40)).toBe(SPLIT_WIDTH.min);
  });

  it("leaves the main pane 480 of the room", () => {
    expect(clampSplitWidth(900, 1000)).toBe(520);
    expect(clampSplitWidth(300, 1000)).toBe(300);
    // Too little room for both: the minimum still holds, and the panel's grid gives the main pane its 480 first.
    expect(clampSplitWidth(320, 600)).toBe(SPLIT_WIDTH.min);
  });

  it("reads anything unreadable as the default", () => {
    expect(clampSplitWidth(Number("wide"))).toBe(320);
  });

  it("maxSplitWidth is the room less the main pane's 480, never under the minimum", () => {
    expect(maxSplitWidth(1000)).toBe(520);
    expect(maxSplitWidth(600)).toBe(SPLIT_WIDTH.min);
  });
});

describe("panesAfterSelect (never swaps the panes: owner decision, RAV-138)", () => {
  it("puts a session in no pane into the main pane, which becomes active, and leaves the split pane", () => {
    expect(panesAfterSelect({ selected: "a", split: "b" }, "c")).toEqual({ selected: "c", split: "b", focused: "main" });
    expect(panesAfterSelect({ selected: "a", split: null }, "b")).toEqual({ selected: "b", split: null, focused: "main" });
  });

  it("makes the pane already showing the session active, in place", () => {
    expect(panesAfterSelect({ selected: "a", split: "b" }, "b")).toEqual({ selected: "a", split: "b", focused: "split" });
    expect(panesAfterSelect({ selected: "a", split: "b" }, "a")).toEqual({ selected: "a", split: "b", focused: "main" });
  });
});

describe("activeSession", () => {
  it("is the split pane's session while it is active, else the main pane's", () => {
    expect(activeSession({ selected: "a", split: "b", focused: "split" })).toBe("b");
    expect(activeSession({ selected: "a", split: "b", focused: "main" })).toBe("a");
    expect(activeSession({ selected: "a", split: null, focused: "split" })).toBe("a");
  });
});

describe("panesAfterClose", () => {
  it("closes the split pane with its session", () => {
    expect(panesAfterClose(["a", "b", "c"], { selected: "a", split: "b" }, "b")).toEqual({ selected: "a", split: null });
  });

  it("selects the main pane's neighbour, passing over the split pane's session", () => {
    expect(panesAfterClose(["a", "b", "c"], { selected: "a", split: "b" }, "a")).toEqual({ selected: "c", split: "b" });
    expect(panesAfterClose(["a", "b", "c"], { selected: "c", split: "b" }, "c")).toEqual({ selected: "a", split: "b" });
  });

  it("moves the split pane's session to the main pane when it is the only one left", () => {
    expect(panesAfterClose(["a", "b"], { selected: "a", split: "b" }, "a")).toEqual({ selected: "b", split: null });
  });

  it("leaves both panes when another tab closes", () => {
    expect(panesAfterClose(["a", "b", "c"], { selected: "a", split: "b" }, "c")).toEqual({ selected: "a", split: "b" });
  });
});

describe("sessionForTarget (RAV-138: changing Target selects that host's terminal tab)", () => {
  const sessions = [
    { id: "a1", hostId: "A" },
    { id: "b1", hostId: "B" },
    { id: "eng", hostId: null },
    { id: "b2", hostId: "B" },
  ];
  const never = () => 0;

  it("selects the session pinned to the new Target", () => {
    expect(sessionForTarget(sessions, "a1", "B", (id) => (id === "b1" ? 2 : 1))).toBe("b1");
  });

  it("of several, selects the one used most recently, else the newest tab", () => {
    expect(sessionForTarget(sessions, "a1", "B", (id) => ({ b1: 5, b2: 3 })[id] ?? 0)).toBe("b1");
    expect(sessionForTarget(sessions, "a1", "B", (id) => ({ b1: 3, b2: 5 })[id] ?? 0)).toBe("b2");
    expect(sessionForTarget(sessions, "a1", "B", never)).toBe("b2");
  });

  it("leaves the selection as it is with no session pinned to the new Target", () => {
    expect(sessionForTarget(sessions, "a1", "C", never)).toBeNull();
  });

  it("never switches away from a session pinned to the engagement alone", () => {
    expect(sessionForTarget(sessions, "eng", "B", never)).toBeNull();
  });

  it("leaves a session already pinned to the new Target selected, and does nothing with no Target", () => {
    expect(sessionForTarget(sessions, "b1", "B", (id) => (id === "b2" ? 9 : 0))).toBeNull();
    expect(sessionForTarget(sessions, "a1", null, never)).toBeNull();
  });

  it("with no tab selected, selects Target's", () => {
    expect(sessionForTarget(sessions, null, "A", never)).toBe("a1");
  });
});

describe("pinMismatch (RAV-138)", () => {
  it("is true only for a session pinned to a host other than Target", () => {
    expect(pinMismatch({ hostId: "A" }, "B")).toBe(true);
    expect(pinMismatch({ hostId: "A" }, "A")).toBe(false);
    expect(pinMismatch({ hostId: null }, "B")).toBe(false);
    expect(pinMismatch({ hostId: "A" }, null)).toBe(false);
    expect(pinMismatch(null, "B")).toBe(false);
  });
});
