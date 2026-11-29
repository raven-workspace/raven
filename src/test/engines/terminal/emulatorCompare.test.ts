import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPARE_EMULATORS_KEY, compareEmulatorsOn, watchEmulators } from "../../../engines/terminal/emulatorCompare";

describe("compareEmulatorsOn", () => {
  it("is off unless the setting is set to 1", () => {
    const storage = (value: string | null) => ({ getItem: (key: string) => (key === COMPARE_EMULATORS_KEY ? value : null) });
    expect(compareEmulatorsOn(storage(null))).toBe(false);
    expect(compareEmulatorsOn(storage("0"))).toBe(false);
    expect(compareEmulatorsOn(storage("1"))).toBe(true);
  });
});

describe("watchEmulators", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const sources = (xterm: string[], libghosttyVt: string[]) => ({
    xterm: vi.fn(async () => xterm),
    libghosttyVt: vi.fn(async () => libghosttyVt),
    differ: vi.fn(),
  });

  it("compares once output has been quiet for a while, and reports the rows that differ", async () => {
    const s = sources(["$ ls", "a"], ["$ ls", "b"]);
    const watch = watchEmulators(s, 500);
    watch.output();
    await vi.advanceTimersByTimeAsync(300);
    watch.output();
    await vi.advanceTimersByTimeAsync(300);
    expect(s.libghosttyVt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(s.libghosttyVt).toHaveBeenCalledTimes(1);
    expect(s.differ).toHaveBeenCalledWith([{ row: 1, libghosttyVt: "b", xterm: "a" }]);
  });

  it("reports nothing when the two agree", async () => {
    const s = sources(["$"], ["$"]);
    watchEmulators(s, 500).output();
    await vi.advanceTimersByTimeAsync(500);
    expect(s.libghosttyVt).toHaveBeenCalledTimes(1);
    expect(s.differ).not.toHaveBeenCalled();
  });

  it("drops a comparison that more output overtakes", async () => {
    let answer: (rows: string[]) => void = () => {};
    const s = { ...sources([], []), libghosttyVt: vi.fn(() => new Promise<string[]>((resolve) => (answer = resolve))) };
    s.xterm.mockResolvedValue(["old"]);
    const watch = watchEmulators(s, 500);
    watch.output();
    await vi.advanceTimersByTimeAsync(500);
    watch.output();
    answer(["new"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.differ).not.toHaveBeenCalled();
  });

  it("stops when disposed, and a failed read is not a difference", async () => {
    const s = { ...sources(["a"], []), libghosttyVt: vi.fn(async () => Promise.reject(new Error("not_found"))) };
    const watch = watchEmulators(s, 500);
    watch.output();
    await vi.advanceTimersByTimeAsync(500);
    expect(s.differ).not.toHaveBeenCalled();
    watch.dispose();
    watch.output();
    await vi.advanceTimersByTimeAsync(500);
    expect(s.libghosttyVt).toHaveBeenCalledTimes(1);
  });
});
