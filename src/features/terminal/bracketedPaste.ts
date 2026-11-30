import type { IDisposable, Terminal } from "@xterm/xterm";

/**
 * Whether each session's shell has bracketed paste on (DECSET 2004), as its pane's xterm.js last parsed it, for Send to
 * terminal to read at the moment it is pressed (RAV-157). Kept past the pane: a hidden panel draws no pane, and a pane
 * drawn again reads the mode back from Rust's redraw, which carries the terminal's modes.
 */
const modes = new Map<string, boolean>();

/** Note `term`'s mode for `sessionId` after each write it parses, until disposed. */
export function trackBracketedPaste(term: Pick<Terminal, "modes" | "onWriteParsed">, sessionId: string): IDisposable {
  return term.onWriteParsed(() => modes.set(sessionId, term.modes.bracketedPasteMode));
}

/** Whether the session's shell has bracketed paste on; null until a pane has parsed any of its output. */
export function bracketedPaste(sessionId: string): boolean | null {
  return modes.get(sessionId) ?? null;
}

/** Forget a closed session's mode. */
export function forgetBracketedPaste(sessionId: string): void {
  modes.delete(sessionId);
}
