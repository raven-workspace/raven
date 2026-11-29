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
