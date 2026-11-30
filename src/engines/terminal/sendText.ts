/**
 * The text Send to terminal types into a session (design spec §2.2, FR-14): the filled command as Copy has it, with
 * nothing in it that could act on its own. Trailing line breaks go, so no Enter is typed; every control character but
 * a tab or a line break goes too, ESC above all, so a value filled in from target output can't end the bracketed paste
 * early (`ESC[201~`) and have the rest run as keys. The pane pastes what is left (bracketed, when the shell asked for
 * it), so a multi-line command waits at the prompt whole.
 */
export function sendableText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    // C0 controls but tab and line feed, DEL, and the C1 controls.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
    .replace(/\n+$/, "");
}

/**
 * How many lines Send to terminal holds back (RAV-157): those of a multi-line `text` (as `sendableText` leaves it) going
 * to a shell not known to have bracketed paste on, which may run every line but the last as it arrives. A mode no pane
 * has read yet (`null`: a session not drawn since it opened or the webview reloaded, or none open yet) counts as off.
 * Zero, so it sends at once, for one line or with bracketed paste on.
 */
export function heldBackLines(text: string, bracketedPaste: boolean | null): number {
  if (bracketedPaste === true) return 0;
  const lines = text.split("\n").length;
  return lines > 1 ? lines : 0;
}
