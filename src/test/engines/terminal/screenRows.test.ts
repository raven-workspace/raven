import headless from "@xterm/headless";
import { describe, expect, it } from "vitest";
import type { IBuffer } from "@xterm/xterm";
import { activeRows, allRows, rowDifferences } from "../../../engines/terminal/screenRows";

/** A headless xterm.js after `bytes`, as the CI check plays a recording. */
async function played(bytes: string, cols: number, rows: number) {
  const term = new headless.Terminal({ cols, rows, allowProposedApi: true });
  await new Promise<void>((resolve) => term.write(bytes, resolve));
  return { buffer: term.buffer.active as unknown as IBuffer, rows: term.rows };
}

describe("screenRows", () => {
  it("reads scrollback and then the screen, with trailing spaces trimmed and a soft wrap kept as a row break", async () => {
    const { buffer, rows } = await played("one   \r\ntwo\r\nabcdefghij", 6, 2);
    expect(allRows(buffer)).toEqual(["one", "two", "abcdef", "ghij"]);
    expect(activeRows(buffer, rows)).toEqual(["abcdef", "ghij"]);
  });

  it("reads a wide character once, with no space for its spacer", async () => {
    const { buffer, rows } = await played("字x", 6, 1);
    expect(activeRows(buffer, rows)).toEqual(["字x"]);
  });

  it("names each row the two read differently, and a row only one of them has", () => {
    expect(rowDifferences(["a", "b"], ["a", "c", "d"])).toEqual([
      { row: 1, libghosttyVt: "b", xterm: "c" },
      { row: 2, libghosttyVt: null, xterm: "d" },
    ]);
    expect(rowDifferences(["a"], ["a"])).toEqual([]);
  });

  it("accepts DEL and U+FEFF, which libghostty-vt keeps and xterm.js drops, and nothing else (RAV-372)", async () => {
    const { buffer } = await played("x\x7fy\r\na\ufeffb", 10, 2);
    const xterm = allRows(buffer);
    expect(xterm).toEqual(["xy", "ab"]);
    expect(rowDifferences(["x\u007fy", "a\ufeffb"], xterm)).toEqual([]);
    expect(rowDifferences(["x\u007fy\ufeffz"], ["xyq"])).toEqual([{ row: 0, libghosttyVt: "x\u007fy\ufeffz", xterm: "xyq" }]);
    expect(rowDifferences(["x\u007f"], ["x", ""])).toEqual([{ row: 1, libghosttyVt: null, xterm: "" }]);
  });
});
