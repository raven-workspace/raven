import type { IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { signedStep } from "../../../engines/terminal/commandBlocks";

/** The line typed at the shell's prompt, with the cursor at its end. */
export interface TypedLine {
  /** What was typed, as the screen shows it: from the prompt's end to the cursor, trailing spaces kept. */
  text: string;
  /** The cursor's cell in the viewport. */
  col: number;
  row: number;
  /**
   * The column a preview after the cursor stops before: one cell short of the right-hand prompt on the cursor's row,
   * so the two never touch, or the pane's width when there is none.
   */
  end: number;
}

/** What a pane knows of the line typed at its shell's prompt. */
export interface PromptInput {
  /** What `terminalAttach` returned: the secret Raven's own marks carry. Marks before it are not read. */
  attached: (markSecret: string) => void;
  /**
   * The line typed at the prompt now, or null: when the shell isn't at a prompt Raven's integration marked, a full-screen
   * program has the screen, the view is scrolled up, the line runs onto a continuation prompt, or anything shows after
   * the cursor (the cursor moved back into the line, or the shell's own suggestion, which keeps its place). The
   * right-hand prompt doesn't count: what its signed mark starts is the shell's prompt, not the line (RAV-353).
   */
  read: () => TypedLine | null;
  /** A number that changes with each prompt the shell shows, so what was decided about one line ends with it. */
  prompt: () => number;
  dispose: () => void;
}

/**
 * Reads the line typed at the prompt from the screen, as VS Code's shell integration falls back to reading a command
 * line from the buffer: from where the signed `133;B` left the cursor (the prompt's end, where typing starts) to the
 * cursor. Only marks with the session's secret count (`signedStep`), so target output can't fake a prompt. A `133;A`,
 * `133;C` or `133;D` ends the line: a new prompt is starting, or the command is running. `changed` hears whenever what
 * `read` gives may have changed.
 *
 * zsh draws its right-hand prompt (`RPROMPT`) after the line, at the row's right, and the integration starts it with a
 * signed `133;P;k=r` (RAV-353). Where that left the cursor is where the right prompt starts: cells from there on are
 * the prompt's, so they don't hide the line. zsh takes the right prompt away (erasing to the line's end, no mark) once
 * the line would reach it; what's then after the cursor starts before the noted column, so it still hides the line.
 */
export function trackPromptInput(term: Terminal, changed: () => void): PromptInput {
  let secret = "";
  let start: { marker: IMarker; col: number } | null = null;
  let right: { marker: IMarker; col: number } | null = null;
  let prompt = 0;

  const forgetRight = () => {
    right?.marker.dispose();
    right = null;
  };
  const forget = () => {
    start?.marker.dispose();
    start = null;
    forgetRight();
  };

  const osc = term.parser.registerOscHandler(133, (data) => {
    const step = signedStep(data, secret);
    if (step === "B") {
      forget();
      prompt++;
      start = { marker: term.registerMarker(0), col: term.buffer.active.cursorX };
      changed();
    } else if (step === "P") {
      // zsh redraws the right prompt, mark and all, whenever it puts it back: the latest is where it is now.
      if (start) {
        forgetRight();
        right = { marker: term.registerMarker(0), col: term.buffer.active.cursorX };
        changed();
      }
    } else if (step !== null && start) {
      forget();
      changed();
    }
    // Not handled: anything else that reads OSC 133 (the captured-line marks) still gets it.
    return false;
  });

  const listeners: IDisposable[] = [
    osc,
    term.onWriteParsed(changed),
    term.onCursorMove(changed),
    term.onScroll(changed),
    term.onResize(changed),
    term.buffer.onBufferChange(changed),
  ];

  const read = (): TypedLine | null => {
    if (!start || start.marker.isDisposed || start.marker.line < 0) return null;
    const buffer = term.buffer.active;
    if (buffer.type !== "normal" || buffer.viewportY !== buffer.baseY) return null;
    const cursorLine = buffer.baseY + buffer.cursorY;
    const first = start.marker.line;
    if (cursorLine < first) return null;
    let text = "";
    for (let row = first; row <= cursorLine; row++) {
      const line = buffer.getLine(row);
      if (!line || (row > first && !line.isWrapped)) return null;
      text += line.translateToString(false, row === first ? start.col : 0, row === cursorLine ? buffer.cursorX : term.cols);
    }
    // The right prompt's cells, when it is on the cursor's row and past the cursor, aren't the line's.
    const rightCol = right && !right.marker.isDisposed && right.marker.line === cursorLine && right.col > buffer.cursorX ? right.col : null;
    const after = buffer.getLine(cursorLine)?.translateToString(true, buffer.cursorX, rightCol ?? term.cols) ?? "";
    const next = buffer.getLine(cursorLine + 1);
    if (after !== "" || (next?.isWrapped && next.translateToString(true) !== "")) return null;
    return { text, col: buffer.cursorX, row: buffer.cursorY, end: rightCol === null ? term.cols : rightCol - 1 };
  };

  return {
    attached: (markSecret) => {
      secret = markSecret;
    },
    read,
    prompt: () => prompt,
    dispose: () => {
      for (const l of listeners) l.dispose();
      forget();
    },
  };
}
