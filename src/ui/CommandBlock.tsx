import { Check, Copy, TerminalWindow } from "@phosphor-icons/react";
import { Fragment } from "react";
import { copyPlain, copySecret } from "../lib/clipboard";
import { cx } from "../lib/cx";
import { useFlash } from "./motion";
import "./CommandBlock.scss";
import { reportError } from "../lib/lockSignal";
import { highlight as highlightText, rangesOf } from "./highlight";
import { IconButton } from "./IconButton";
import { escapeRegExp } from "../engines/regex";
import { findPlaceholders } from "../engines/checklist/template";
import { ariaKeys, matches, SHORTCUTS } from "../lib/shortcuts";
import type { Hint } from "./HintLine";

/**
 * The keys of a command block with Send to terminal, listed as the Shortcuts popover's "Command blocks" group by the
 * lists that show such blocks (design §6.6). One constant, since the group keeps the first one mounted.
 */
export const COMMAND_BLOCK_HINTS: Hint[] = [
  { keys: SHORTCUTS.copy, label: "copy command", priority: 1 },
  { keys: SHORTCUTS.sendToTerminal, label: "send command to terminal", priority: 1 },
];

export interface CommandBlockProps {
  text: string;
  label?: string;
  /** Names the focusable command text for screen readers ("Command: <name>"). */
  name?: string;
  onCopy?: () => void;
  /** When the shown text is masked, the real command Copy puts on the clipboard (treated as a secret). */
  copyText?: string;
  /** Accessible name of the Copy button when "Copy" alone is ambiguous. */
  copyLabel?: string;
  /** Render `{TOKEN}` placeholders (as the template module's grammar reads them) in the warn colour. */
  placeholders?: boolean;
  /** Exact strings to render in the warn colour wherever they occur (the unresolved tokens of a filled command). */
  tokens?: string[];
  /**
   * Replaces the default copy: the caller decides what reaches the clipboard (the copy guard). Resolve to "guarded"
   * when the copy was held back, so the button does not show the done check.
   */
  onCopyAction?: (button: HTMLButtonElement) => Promise<"copied" | "guarded"> | void;
  /** A search to mark in the shown text (`<mark data-match>`); what copies is never changed. */
  highlight?: RegExp | null;
  /**
   * `false` keeps every line whole and scrolls the block sideways instead (output, tables and diagrams drawn in text,
   * whose columns are the content). Commands wrap, so a long one is seen whole before it is copied.
   */
  wrap?: boolean;
  /** The Copy button's tab index; `-1` takes it out of the Tab order when the block around it is the one stop. */
  copyTabIndex?: number;
  /** Squares the bottom corners so the command's output can join the box from below (a logged step). */
  attached?: boolean;
  /**
   * Send to terminal (design spec §2.2): a button before Copy, and ⌘↵ while focus is in the block (⌘C copies there). The caller types the
   * command into the terminal; without it the block has Copy alone. A click hands it the Send button, for a caller that
   * holds the send back to keep focus on; ⌘↵ hands it null, since focus is already in the block.
   */
  onSend?: (button: HTMLButtonElement | null) => void;
  /** Accessible name of the Send to terminal button when "Send to terminal" alone is ambiguous. */
  sendLabel?: string;
  /**
   * Shows only the first 4 lines (80px) (design spec §5.5, Long payloads). Only what shows is shortened: Copy, ⌘C and
   * Send still take the whole text.
   */
  clamped?: boolean;
  /** With `clamped`, fades the last 24px out: set it once the text is known to run past the 4 lines. */
  faded?: boolean;
}


/** Splits one whitespace-free token into plain and warn parts (the capture group puts matches at odd indexes). */
function marks(token: string, re: RegExp | null): { text: string; warn: boolean }[] {
  if (!re) return [{ text: token, warn: false }];
  return token
    .split(re)
    .map((text, i) => ({ text, warn: i % 2 === 1 }))
    .filter((m) => m.text !== "");
}

export function CommandBlock({ text, label, name, onCopy, placeholders, tokens, copyText, copyLabel, onCopyAction, highlight, wrap = true, copyTabIndex, attached, onSend, sendLabel, clamped, faded }: CommandBlockProps) {
  const [copied, flashDone] = useFlash(1200);
  const warned = placeholders ? findPlaceholders(text).map((p) => text.slice(p.start, p.end)) : [];
  const pattern = [...new Set([...warned, ...(tokens ?? [])])].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const re = pattern.length > 0 ? new RegExp(`(${pattern.join("|")})`) : null;
  const found = rangesOf(text, highlight);
  const pieces = text.split(/(\s+)/);
  // Where each piece starts in `text`, so a match is marked across the token spans (only worked out with a search).
  const starts: number[] = [];
  if (found.length > 0) pieces.reduce((at, t) => (starts.push(at), at + t.length), 0);
  return (
    <div className="command-block">
      {label && <span className="command-block__label">{label}</span>}
      <div
        className={cx("command-block__box", attached && "command-block__box--attached", onSend && "command-block__box--send")}
        // Send's track leaves a narrow column (the host page at 1100px) about 36 code characters, and design spec §2.2
        // has the command text wrap anywhere: a long token may break there rather than push the buttons out.
        {...(onSend
          ? { "data-audit-allow": "mid-token-wrap", "data-audit-reason": "Design spec §2.2: with Send to terminal's track, the command text wraps anywhere" }
          : {})}
        onKeyDown={onSend && ((e) => {
          if (e.defaultPrevented) return;
          // ⌘C copies the command, as its Copy button does (design spec §3.1), unless text is selected: that copies as
          // it always does.
          if (matches(SHORTCUTS.copy, e.nativeEvent) && !window.getSelection()?.toString()) {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.querySelector<HTMLButtonElement>("[data-command-copy]")?.click();
            return;
          }
          if (!matches(SHORTCUTS.sendToTerminal, e.nativeEvent)) return;
          e.preventDefault();
          e.stopPropagation();
          onSend(null);
        })}
      >
        <pre
          className={cx("command-block__text", wrap ? "command-block__text--wrap" : "command-block__text--scroll", clamped && "command-block__text--clamped", clamped && faded && "command-block__text--faded")}
          {...(name ? { role: "group", "aria-label": `Command: ${name}` } : {})}
        >
          <code>
            {pieces.map((t, i) => {
              if (t === "") return null;
              if (found.length === 0) {
                if (/^\s+$/.test(t)) return <Fragment key={i}>{t}</Fragment>;
                return (
                  <span key={i} data-token className="command-block__token">
                    {marks(t, re).map((m, j) => (m.warn ? <mark key={j} className="command-block__warn">{m.text}</mark> : m.text))}
                  </span>
                );
              }
              const at = starts[i];
              if (/^\s+$/.test(t)) return <Fragment key={i}>{highlightText(t, at, found)}</Fragment>;
              const parts = marks(t, re);
              const partStarts: number[] = [];
              parts.reduce((n, p) => (partStarts.push(n), n + p.text.length), at);
              // Each space-separated token never breaks (browsers would otherwise break after a hyphen), even around a
              // placeholder; the spaces between tokens are the only break points.
              return (
                <span key={i} data-token className="command-block__token">
                  {parts.map((m, j) => {
                    const shown = highlightText(m.text, partStarts[j], found);
                    return m.warn ? <mark key={j} className="command-block__warn">{shown}</mark> : <Fragment key={j}>{shown}</Fragment>;
                  })}
                </span>
              );
            })}
          </code>
        </pre>
        {onSend && (
          <IconButton
            icon={TerminalWindow}
            label={sendLabel ?? "Send to terminal"}
            shortcut={SHORTCUTS.sendToTerminal}
            {...(copyTabIndex !== undefined ? { tabIndex: copyTabIndex } : {})}
            onClick={(e) => onSend(e.currentTarget)}
          />
        )}
        <IconButton
          icon={copied ? Check : Copy}
          label={copyLabel ?? "Copy"}
          // With Send to terminal the block takes keys of its own, ⌘C among them.
          {...(onSend ? { shortcut: SHORTCUTS.copy, "aria-keyshortcuts": ariaKeys(SHORTCUTS.copy), "data-command-copy": true } : {})}
          {...(copyTabIndex !== undefined ? { tabIndex: copyTabIndex } : {})}
          onClick={(e) => {
            // A failed copy (a locked vault included) goes to the shared error path, never an unhandled rejection, and
            // the done check shows only once the copy succeeded.
            if (onCopyAction) {
              void Promise.resolve(onCopyAction(e.currentTarget)).then((r) => {
                if (r !== "guarded") flashDone();
              }, reportError);
              return;
            }
            (copyText === undefined ? copyPlain(text) : copySecret(copyText)).then(flashDone, reportError);
            onCopy?.();
          }}
        />
      </div>
    </div>
  );
}
