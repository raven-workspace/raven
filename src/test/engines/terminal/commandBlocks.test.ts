import { describe, expect, it, vi } from "vitest";
import { blockRows, CommandBlocks, PAIR_WINDOW_MS, parseOsc133, type Block, type Place } from "../../../engines/terminal/commandBlocks";

describe("parseOsc133", () => {
  it("reads the step and the secret", () => {
    expect(parseOsc133("A;raven_secret=ab12")).toEqual({ kind: "A", secret: "ab12" });
    expect(parseOsc133("C;cmdline_url=nmap%20-p-;raven_secret=ab12")).toEqual({ kind: "C", secret: "ab12" });
    expect(parseOsc133("D;0;raven_secret=ab12")).toEqual({ kind: "D", secret: "ab12" });
  });

  it("gives no secret to a mark without one, or with an empty one", () => {
    expect(parseOsc133("D;0")).toEqual({ kind: "D", secret: null });
    expect(parseOsc133("B;raven_secret=")).toEqual({ kind: "B", secret: null });
  });

  it("reads nothing from another kind of OSC 133", () => {
    expect(parseOsc133("P;k=i")).toBeNull();
    expect(parseOsc133("")).toBeNull();
  });
});

const at = (line: number, col = 0): Place => ({ line, col });

describe("blockRows", () => {
  it("runs from the 133;C row to the row before the 133;D", () => {
    expect(blockRows({ secret: "s", start: at(3), end: at(6) })).toEqual({ first: 3, last: 5 });
  });

  it("takes in the 133;D row when the output didn't end with a newline", () => {
    expect(blockRows({ secret: "s", start: at(3), end: at(4, 9) })).toEqual({ first: 3, last: 4 });
  });

  it("has no rows for a command that printed nothing, or whose start isn't known", () => {
    expect(blockRows({ secret: "s", start: at(3), end: at(3) })).toBeNull();
    expect(blockRows({ secret: "s", start: null, end: at(9) })).toBeNull();
  });

  it("leaves out rows trimmed from the buffer", () => {
    expect(blockRows({ secret: "s", start: at(-1), end: at(4) })).toEqual({ first: 0, last: 3 });
    expect(blockRows({ secret: "s", start: at(-1), end: at(-1) })).toBeNull();
  });
});

describe("CommandBlocks", () => {
  function setup() {
    const paired: [number, Block][] = [];
    const dropped = vi.fn<(place: Place) => void>();
    const blocks = new CommandBlocks<Place>((id, block) => paired.push([id, block]), dropped);
    const run = (secret: string, from: number, to: number, now = 0) => {
      blocks.mark({ kind: "C", secret }, () => at(from), now);
      blocks.mark({ kind: "D", secret }, () => at(to), now);
    };
    return { blocks, paired, dropped, run };
  }

  it("pairs blocks with finished commands in order, whichever comes first", () => {
    const { blocks, paired, run } = setup();
    run("s", 1, 3);
    blocks.finished(1, 0);
    blocks.finished(2, 0);
    run("s", 4, 6);
    expect(paired.map(([id, b]) => [id, b.start?.line, b.end.line])).toEqual([
      [1, 1, 3],
      [2, 4, 6],
    ]);
  });

  it("a new prompt closes a command that never ended, as Rust reads it", () => {
    const { blocks, paired, dropped } = setup();
    blocks.mark({ kind: "C", secret: "s" }, () => at(1), 0);
    blocks.mark({ kind: "A", secret: "s" }, () => at(2), 0);
    blocks.mark({ kind: "D", secret: "s" }, () => at(3), 0);
    blocks.finished(1, 0);
    expect(dropped).toHaveBeenCalledWith(at(1));
    // The end alone: a command whose start the pane didn't see.
    expect(paired.map(([, b]) => b.start)).toEqual([null]);
  });

  it("drops a block or finish whose partner never came, so the next ones pair", () => {
    const { blocks, paired, dropped, run } = setup();
    run("s", 1, 2, 0);
    blocks.finished(8, PAIR_WINDOW_MS + 1);
    expect(dropped).toHaveBeenCalledTimes(2);
    expect(paired).toEqual([]);
    run("s", 4, 5, PAIR_WINDOW_MS + 2);
    expect(paired.map(([id, b]) => [id, b.start?.line])).toEqual([[8, 4]]);
  });

  it("after the first pairing, only the paired block's secret counts", () => {
    const { blocks, paired, run } = setup();
    run("s", 1, 2);
    blocks.finished(1, 0);
    run("x", 3, 4);
    run("s", 5, 6);
    blocks.finished(2, 0);
    expect(paired.map(([id, b]) => [id, b.start?.line])).toEqual([
      [1, 1],
      [2, 5],
    ]);
  });

  it("a redraw lets go of what it saw and forgets finishes waiting", () => {
    const { blocks, paired, dropped, run } = setup();
    blocks.finished(1, 0);
    blocks.mark({ kind: "C", secret: "s" }, () => at(9), 0);
    blocks.reset();
    expect(dropped).toHaveBeenCalledWith(at(9));
    run("s", 1, 2);
    expect(paired).toEqual([]);
    blocks.finished(2, 0);
    expect(paired.map(([id]) => id)).toEqual([2]);
  });
});
