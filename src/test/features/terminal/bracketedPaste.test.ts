import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it } from "vitest";
import { bracketedPaste, forgetBracketedPaste, trackBracketedPaste } from "../../../features/terminal/bracketedPaste";

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
/** xterm.js tells `onWriteParsed` once a frame, after the write's callback. */
const parsed = (term: Terminal) => new Promise<void>((resolve) => {
  const d = term.onWriteParsed(() => {
    d.dispose();
    resolve();
  });
});

afterEach(() => forgetBracketedPaste("s1"));

describe("trackBracketedPaste (Send to terminal, RAV-157)", () => {
  it("follows the shell turning bracketed paste on (ESC[?2004h) and off (ESC[?2004l), as xterm.js parses it", async () => {
    const term = new Terminal({ allowProposedApi: true });
    const tracked = trackBracketedPaste(term, "s1");
    expect(bracketedPaste("s1")).toBeNull();
    let next = parsed(term);
    await write(term, "\x1b[?2004h$ ");
    await next;
    expect(bracketedPaste("s1")).toBe(true);
    next = parsed(term);
    await write(term, "nc -lvnp 4444\r\n\x1b[?2004l");
    await next;
    expect(bracketedPaste("s1")).toBe(false);
    tracked.dispose();
    term.dispose();
  });

  it("keeps the mode once the pane goes (a hidden panel), until the session is forgotten", async () => {
    const term = new Terminal({ allowProposedApi: true });
    const tracked = trackBracketedPaste(term, "s1");
    const next = parsed(term);
    await write(term, "\x1b[?2004l");
    await next;
    tracked.dispose();
    term.dispose();
    expect(bracketedPaste("s1")).toBe(false);
    forgetBracketedPaste("s1");
    expect(bracketedPaste("s1")).toBeNull();
  });
});
