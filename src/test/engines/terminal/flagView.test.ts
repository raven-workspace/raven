// Proof drawn off screen (design spec §2.3, RAV-308): which rows of a session's buffer a flag's screenshot shows.
import headless from "@xterm/headless";
import { describe, expect, it } from "vitest";
import type { IBuffer } from "@xterm/xterm";
import { flagViewTop } from "../../../engines/terminal/flagView";
import { rowsFrom as rowList } from "../../../engines/terminal/screenRows";

const rowsFrom = (buffer: IBuffer, top: number, rows: number) => rowList(buffer, top, rows).join("\n");

const FLAG = "0123456789abcdef";

async function played(bytes: string, cols: number, rows: number) {
  const term = new headless.Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true });
  await new Promise<void>((resolve) => term.write(bytes, resolve));
  return term.buffer.active as unknown as IBuffer;
}

const lines = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i}\r\n`).join("");

describe("flagViewTop", () => {
  it("is the active screen when the flag is on it", async () => {
    const buffer = await played(`${lines("before", 10)}cat proof.txt\r\n${FLAG}\r\n$ `, 40, 5);
    expect(buffer.baseY).toBeGreaterThan(0);
    expect(flagViewTop(buffer, 5, FLAG)).toBe(buffer.baseY);
  });

  it("is the screen ending on the flag's row once the flag has scrolled into scrollback", async () => {
    const buffer = await played(`${lines("before", 10)}cat proof.txt\r\n${FLAG}\r\n${lines("after", 20)}`, 40, 5);
    const top = flagViewTop(buffer, 5, FLAG)!;
    expect(rowsFrom(buffer, top, 5).split("\n")).toEqual(["before 7", "before 8", "before 9", "cat proof.txt", FLAG]);
  });

  it("is the top of the buffer when the flag is within the first screen of it", async () => {
    const buffer = await played(`${FLAG}\r\n${lines("after", 20)}`, 40, 5);
    expect(flagViewTop(buffer, 5, FLAG)).toBe(0);
  });

  it("finds a flag wider than the screen across the rows it wraps over, and shows its first row", async () => {
    const buffer = await played(`${lines("before", 10)}${FLAG}\r\n${lines("after", 20)}`, 10, 5);
    const top = flagViewTop(buffer, 5, FLAG)!;
    const shown = rowsFrom(buffer, top, 5);
    expect(shown.replace(/\n/g, "")).toContain(FLAG);
  });

  it("ends the view on the flag's row inside a logical line taller than the screen (minified HTML)", async () => {
    const page = `<html>${"x".repeat(200)}${FLAG}</html>`;
    const buffer = await played(`${lines("before", 10)}${page}\r\n${lines("after", 20)}`, 10, 5);
    const top = flagViewTop(buffer, 5, FLAG)!;
    const shown = rowsFrom(buffer, top, 5);
    expect(shown.replace(/\n/g, "")).toContain(FLAG);
    // The view ends on the row the flag ends on: its last row holds the flag's last character.
    expect(shown.split("\n").at(-1)).toContain(FLAG.at(-1));
    expect(rowsFrom(buffer, top + 5, 1).replace(/\n/g, "")).not.toContain(FLAG.slice(-2));
  });

  it("ends the view on the flag's row when the tall line is on the active screen's last rows", async () => {
    const page = `${"y".repeat(100)}${FLAG}`;
    const buffer = await played(`${lines("before", 10)}${page}\r\n$ `, 10, 5);
    const top = flagViewTop(buffer, 5, FLAG)!;
    expect(rowsFrom(buffer, top, 5).replace(/\n/g, "")).toContain(FLAG);
  });

  it("takes the latest printing of the flag", async () => {
    const buffer = await played(`${FLAG}\r\n${lines("middle", 20)}${FLAG}\r\n${lines("after", 20)}`, 40, 5);
    const top = flagViewTop(buffer, 5, FLAG)!;
    expect(rowsFrom(buffer, top, 5).split("\n")).toEqual(["middle 16", "middle 17", "middle 18", "middle 19", FLAG]);
  });

  it("is null when the buffer no longer holds the flag", async () => {
    const buffer = await played(lines("other", 20), 40, 5);
    expect(flagViewTop(buffer, 5, FLAG)).toBeNull();
    expect(flagViewTop(buffer, 5, "")).toBeNull();
  });
});
