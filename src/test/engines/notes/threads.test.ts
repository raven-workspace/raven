import { describe, expect, it } from "vitest";
import { closeThread, openThreads, toggleThreadPrefix, typedClose, withTypedMark } from "../../../engines/notes/threads";

describe("openThreads", () => {
  it('finds "? " lines and skips fenced code', () => {
    const body = ["intro", "? why is 8080 open", "  ? indented one", "?no space", "```", "? inside fence", "```", "~~~", "? tilde fence", "~~~", "? after"].join("\n");
    expect(openThreads(body)).toEqual([
      { line: 1, text: "why is 8080 open" },
      { line: 2, text: "indented one" },
      { line: 10, text: "after" },
    ]);
  });
  it("is empty for an empty body", () => {
    expect(openThreads("")).toEqual([]);
  });
});

describe("toggleThreadPrefix", () => {
  it("adds and removes", () => {
    expect(toggleThreadPrefix("a\nb\nc", 1)).toBe("a\n? b\nc");
    expect(toggleThreadPrefix("a\n? b\nc", 1)).toBe("a\nb\nc");
    expect(toggleThreadPrefix("  x", 0)).toBe("  ? x");
    expect(toggleThreadPrefix("  ? x", 0)).toBe("  x");
  });
  it("ignores a line out of range", () => {
    expect(toggleThreadPrefix("a", 5)).toBe("a");
  });
});

describe("closeThread", () => {
  it("marks ✓ or ✗", () => {
    expect(closeThread("a\n? b\nc", 1, "panned")).toBe("a\n✓ b\nc");
    expect(closeThread("a\n  ? b\nc", 1, "dead")).toBe("a\n  ✗ b\nc");
  });
  it("leaves a line that is not a thread alone", () => {
    expect(closeThread("a\nb", 1, "dead")).toBe("a\nb");
  });
});

describe("typedClose", () => {
  const body = "intro\n  ? why 8080\n```\n? fenced\n```";
  const insert = (b: string, at: number, key: string) => b.slice(0, at) + key + b.slice(at);
  it("finds + or x typed right after the ? of an open thread line", () => {
    expect(typedClose(body, insert(body, 9, "+"))).toEqual({ line: 1, text: "why 8080", outcome: "panned", mark: 8 });
    expect(typedClose(body, insert(body, 9, "x"))).toEqual({ line: 1, text: "why 8080", outcome: "dead", mark: 8 });
  });
  it("ignores other keys, other places, fenced lines and pastes", () => {
    expect(typedClose(body, insert(body, 9, "X"))).toBeNull();
    expect(typedClose(body, insert(body, 10, "x"))).toBeNull();
    expect(typedClose(body, insert(body, 8, "x"))).toBeNull();
    expect(typedClose(body, insert(body, 24, "x"))).toBeNull();
    expect(typedClose(body, insert(body, 9, "x+"))).toBeNull();
    expect(typedClose("?no space", "?xno space")).toBeNull();
  });
});

describe("withTypedMark", () => {
  it("puts the x back after an open thread's ?, and leaves other lines alone", () => {
    expect(withTypedMark("a\n  ? b", 1)).toBe("a\n  ?x b");
    expect(withTypedMark("a\nb", 1)).toBe("a\nb");
  });
});
