import { describe, expect, it } from "vitest";
import { clampPanelHeight, PANEL_HEIGHT, selectedAfterClose, sessionLabel } from "../../../engines/terminal/panel";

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
});
