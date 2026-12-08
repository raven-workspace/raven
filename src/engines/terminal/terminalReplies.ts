// What xterm.js sends the shell on its own, rather than anything typed: its replies to the shell's queries and its
// reports. They reach the shell through the same `onData` as keys and pastes, so a pane that must tell typing apart
// (the Arsenal suggestion, which typing takes away, design spec §2.3) asks here.

const TERMINAL_REPLIES = new RegExp(
  "^(?:" +
    [
      "\\x1b\\[[IO]", // focus in, focus out
      "\\x1b\\[\\d+;\\d+R", // cursor position (DSR 6)
      "\\x1b\\[\\d+n", // device status (DSR 5)
      "\\x1b\\[[?>=][\\d;]*c", // device attributes
      "\\x1b\\[\\??[\\d;]*\\$y", // mode reports (DECRQM)
      "\\x1b\\[<\\d+;\\d+;\\d+[Mm]", // SGR mouse
      "\\x1b\\[M[\\s\\S]{3}", // X10 mouse
      "\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)", // OSC replies (colours)
      "\\x1bP[^\\x1b]*\\x1b\\\\", // DCS replies
    ].join("|") +
    ")+$",
);

/**
 * Whether `data`, as xterm.js hands it to the shell, is only the terminal's own replies rather than anything typed:
 * focus in and out (`CSI I`, `CSI O`, once a program turns on focus reporting), cursor-position and device-attribute
 * replies, mode reports, mouse reports, and OSC or DCS replies. A key whose sequence looks like one (Ctrl+F3's
 * `CSI 1;5R` in xterm's old encoding) is read as a reply; it still reaches the shell.
 */
export function isTerminalReply(data: string): boolean {
  return TERMINAL_REPLIES.test(data);
}
