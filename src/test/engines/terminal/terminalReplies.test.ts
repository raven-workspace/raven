import { describe, expect, it } from "vitest";
import { isTerminalReply } from "../../../engines/terminal/terminalReplies";

describe("isTerminalReply", () => {
  it("knows xterm.js's own replies, which type nothing", () => {
    for (const data of [
      "\x1b[I",
      "\x1b[O",
      "\x1b[12;40R",
      "\x1b[0n",
      "\x1b[?1;2c",
      "\x1b[>0;276;0c",
      "\x1b[?2004;1$y",
      "\x1b[<0;10;5M",
      "\x1b[<0;10;5m",
      "\x1b[M !!",
      "\x1b]11;rgb:0000/0000/0000\x1b\\",
      "\x1bP1$r0m\x1b\\",
      "\x1b[I\x1b[O",
    ]) {
      expect(isTerminalReply(data), JSON.stringify(data)).toBe(true);
    }
  });

  it("takes keys and pastes as typing", () => {
    for (const data of [
      "/",
      "a",
      " ",
      "\t",
      "\r",
      "\x7f",
      "\x03",
      "\x1b",
      "\x1b[A",
      "\x1b[3~",
      "\x1bb",
      "/usr/share/wordlists/x.txt",
      "\x1b[200~ls\x1b[201~",
      "\x1b[I/",
    ]) {
      expect(isTerminalReply(data), JSON.stringify(data)).toBe(false);
    }
  });
});
