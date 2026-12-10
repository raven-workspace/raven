import { describe, expect, it, vi } from "vitest";
import { blockRows, isSignedMark, Osc133Scanner, signedStep, PLACES_KEPT, ShownBlocks, type Block, type Place } from "../../../engines/terminal/commandBlocks";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("Osc133Scanner (as Rust's SignedMarks reads OSCs)", () => {
  it("finds each OSC 133 with its text and where it ends, just past a BEL", () => {
    const scan = new Osc133Scanner();
    const out = "ab\x1b]133;C;cmdline_url=id;raven_secret=s\x07out\r\n\x1b]133;D;0;raven_secret=s\x07";
    expect(scan.feed(bytes(out), 100)).toEqual([
      { data: "C;cmdline_url=id;raven_secret=s", end: 100 + out.indexOf("\x07") + 1 },
      { data: "D;0;raven_secret=s", end: 100 + out.length },
    ]);
  });

  it("ends an OSC at an ESC, before it, as ST or as the start of the next sequence", () => {
    const scan = new Osc133Scanner();
    const out = "\x1b]133;A;raven_secret=s\x1b\\x";
    expect(scan.feed(bytes(out), 0)).toEqual([{ data: "A;raven_secret=s", end: out.indexOf("\x1b\\") }]);
  });

  it("keeps its place across batches, and counts a redraw's marks with no offset", () => {
    const scan = new Osc133Scanner();
    expect(scan.feed(bytes("\x1bc\x1b]133;A\x07"), null)).toEqual([{ data: "A", end: null }]);
    expect(scan.feed(bytes("\x1b]133;D;"), 0)).toEqual([]);
    expect(scan.feed(bytes("0\x07"), 8)).toEqual([{ data: "D;0", end: 10 }]);
  });

  it("drops an OSC that CAN or SUB cancels, and other OSCs", () => {
    const scan = new Osc133Scanner();
    expect(scan.feed(bytes("\x1b]133;D;0\x18\x07\x1b]0;title\x07\x1b]1337;x\x07"), 0)).toEqual([]);
  });
});

describe("signedStep (the Arsenal suggestion reads the prompt's 133;B, RAV-220)", () => {
  it("names each of Raven's own steps, signed with the session's secret", () => {
    expect(signedStep("A;raven_secret=ab", "ab")).toBe("A");
    expect(signedStep("B;raven_secret=ab", "ab")).toBe("B");
    expect(signedStep("C;cmdline_url=id;raven_secret=ab", "ab")).toBe("C");
    expect(signedStep("D;0;raven_secret=ab", "ab")).toBe("D");
  });

  it("names nothing unsigned, signed with another secret or twice, or before the secret is known", () => {
    expect(signedStep("B", "ab")).toBeNull();
    expect(signedStep("B;raven_secret=cd", "ab")).toBeNull();
    expect(signedStep("B;raven_secret=ab;raven_secret=ab", "ab")).toBeNull();
    expect(signedStep("B;raven_secret=", "")).toBeNull();
    expect(signedStep("E;raven_secret=ab", "ab")).toBeNull();
  });

  it("names the right-hand prompt's start, a signed 133;P of kind r, and no other prompt kind (RAV-353)", () => {
    expect(signedStep("P;k=r;raven_secret=ab", "ab")).toBe("P");
    expect(signedStep("P;k=r", "ab")).toBeNull();
    expect(signedStep("P;k=r;raven_secret=cd", "ab")).toBeNull();
    expect(signedStep("P;raven_secret=ab", "ab")).toBeNull();
    expect(signedStep("P;k=s;raven_secret=ab", "ab")).toBeNull();
    expect(signedStep("P;k=r;k=s;raven_secret=ab", "ab")).toBeNull();
    expect(isSignedMark("P;k=r;raven_secret=ab", "ab")).toBe(false);
  });
});

describe("isSignedMark (as Rust's SignedMarks::finish reads the secret)", () => {
  it("is a 133;C or 133;D carrying the secret once", () => {
    expect(isSignedMark("C;cmdline_url=id;raven_secret=ab", "ab")).toBe(true);
    expect(isSignedMark("D;0;raven_secret=ab", "ab")).toBe(true);
  });

  it("isn't a mark with no secret, another one, the option twice, or a prompt or input mark", () => {
    expect(isSignedMark("D;0", "ab")).toBe(false);
    expect(isSignedMark("C;raven_secret=abc", "ab")).toBe(false);
    expect(isSignedMark("C;raven_secret=ab;raven_secret=ab", "ab")).toBe(false);
    expect(isSignedMark("A;raven_secret=ab", "ab")).toBe(false);
    // A 133;D's first field is its exit code, never the secret.
    expect(isSignedMark("D;raven_secret=ab", "ab")).toBe(false);
    expect(isSignedMark("C;raven_secret=", "")).toBe(false);
  });
});

const at = (line: number, col = 0): Place => ({ line, col });

describe("blockRows", () => {
  it("runs from the 133;C row to the row before the 133;D", () => {
    expect(blockRows({ start: at(3), end: at(6) })).toEqual({ first: 3, last: 5 });
  });

  it("takes in the 133;D row when the output didn't end with a newline", () => {
    expect(blockRows({ start: at(3), end: at(4, 9) })).toEqual({ first: 3, last: 4 });
  });

  it("has no rows for a command that printed nothing, or whose start isn't known", () => {
    expect(blockRows({ start: at(3), end: at(3) })).toBeNull();
    expect(blockRows({ start: null, end: at(9) })).toBeNull();
  });

  it("leaves out rows trimmed from the buffer", () => {
    expect(blockRows({ start: at(-1), end: at(4) })).toEqual({ first: 0, last: 3 });
    expect(blockRows({ start: at(-1), end: at(-1) })).toBeNull();
  });
});

describe("ShownBlocks", () => {
  function setup() {
    const paired: [number, Block][] = [];
    const dropped = vi.fn<(place: Place) => void>();
    const blocks = new ShownBlocks<Place>((id, block) => paired.push([id, block]), dropped);
    return { blocks, paired, dropped };
  }

  it("pairs a command with the places at the offsets Rust named, whichever comes first", () => {
    const { blocks, paired } = setup();
    blocks.place(10, at(1));
    blocks.place(40, at(4));
    blocks.finished({ commandId: 1, outputStart: 10, outputEnd: 40 });
    blocks.finished({ commandId: 2, outputStart: 60, outputEnd: 90 });
    blocks.place(60, at(5));
    expect(paired).toEqual([[1, { start: at(1), end: at(4) }]]);
    blocks.place(90, at(8));
    expect(paired.at(-1)).toEqual([2, { start: at(5), end: at(8) }]);
  });

  it("gives the place of a mark waiting to be named, for a caught shell's commands, and keeps it waiting (RAV-158)", () => {
    const { blocks, paired } = setup();
    blocks.place(10, at(1));
    expect(blocks.placeAt(10)).toEqual(at(1));
    expect(blocks.placeAt(11)).toBeUndefined();
    blocks.place(40, at(4));
    blocks.finished({ commandId: 1, outputStart: 10, outputEnd: 40 });
    expect(paired).toEqual([[1, { start: at(1), end: at(4) }]]);
    expect(blocks.placeAt(10)).toBeUndefined();
  });

  it("ignores places Rust never names, whatever order they come in", () => {
    const { blocks, paired } = setup();
    // Forged marks inside the output, and an orphan block before it.
    for (const [end, line] of [[5, 0], [12, 2], [20, 3], [30, 4], [40, 6]] as const) blocks.place(end, at(line));
    blocks.finished({ commandId: 7, outputStart: 12, outputEnd: 40 });
    expect(paired).toEqual([[7, { start: at(2), end: at(6) }]]);
  });

  it("pairs a command whose start was in the redraw with no start", () => {
    const { blocks, paired } = setup();
    blocks.place(30, at(4));
    blocks.finished({ commandId: 7, outputStart: null, outputEnd: 30 });
    expect(paired).toEqual([[7, { start: null, end: at(4) }]]);
  });

  it("lets go of every place before a named command's end: Rust names them in order", () => {
    const { blocks, dropped } = setup();
    blocks.place(5, at(0));
    blocks.place(10, at(1));
    blocks.place(40, at(4));
    blocks.place(60, at(5));
    blocks.finished({ commandId: 1, outputStart: 10, outputEnd: 40 });
    expect(dropped.mock.calls).toEqual([[at(0)]]);
    blocks.dispose();
    expect(dropped).toHaveBeenLastCalledWith(at(5));
  });

  it("lets go of the oldest places nothing named, and of the rest when disposed", () => {
    const { blocks, dropped } = setup();
    for (let i = 0; i <= PLACES_KEPT; i++) blocks.place(i, at(i));
    expect(dropped).toHaveBeenCalledWith(at(0));
    expect(dropped).toHaveBeenCalledTimes(1);
    blocks.dispose();
    expect(dropped).toHaveBeenCalledTimes(PLACES_KEPT + 1);
  });
});
