import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type RefObject } from "react";
import { closeThread, openThreads, toggleThreadPrefix, typedClose, withTypedMark } from "../../../engines/notes/threads";
import { cx } from "../../../lib/cx";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { textareaCaretOffset, textareaCaretRect } from "../../../lib/textareaCaret";
import { RavenError } from "../../../types/errors";
import { ErrorState, Textarea, Toggle, useSurfaceShortcuts, type Hint } from "../../../ui/index";
import { CloseThreadPopover, type ClosingDone, type ClosingThread } from "../CloseThreadPopover/CloseThreadPopover";
import { ThreadsList } from "../ThreadsList/ThreadsList";
import { useNote, useRuledOut } from "../queries";
import { RuledOutList } from "../RuledOutList/RuledOutList";
import { flushQuietly, noteKey, useNotesStore, type NoteTarget } from "../useNotesStore";
import "./NoteEditor.scss";

/**
 * Raw Markdown, typed fast: no macOS text services in WKWebView (autocapitalised lines, inline writing
 * suggestions that Return or "-" interact with, substitutions). `writingsuggestions` (Safari 18+) has no React type.
 */
const NO_TEXT_SERVICES = {
  spellCheck: false,
  autoCorrect: "off",
  autoCapitalize: "off",
  autoComplete: "off",
  writingsuggestions: "false",
} as const;

/** The Shortcuts popover's Notes group (design §3.1): closing a thread by typing after its `?` (§2.8). */
const NOTES_HINTS: Hint[] = [
  { keys: "?+", label: "close thread, panned out", priority: 1 },
  { keys: "?x", label: "close thread, dead end", priority: 1 },
];

/** A thread being closed, and where focus goes back to when the popover goes. */
type Closing = ClosingThread & (
  | { from: "button"; button: HTMLElement }
  /** `?x` typed: the offset of the line's `?`. The `x` shows in the note but is never saved. */
  | { from: "typed"; mark: number }
);

/**
 * One note's text: open threads, the textarea (autosaved through the notes store, so text is never dropped),
 * ⌘/ to toggle a thread on the caret line, and the Private toggle. Used by the Notes tab, the notes panel and the
 * finding split. `page` is the Notes tab (design §2.8): the two lists side by side, a small Private toggle.
 */
export function NoteEditor({ target, textRef, className, page }: {
  target: NoteTarget;
  textRef?: RefObject<HTMLTextAreaElement | null>;
  className?: string;
  page?: boolean;
}) {
  const key = noteKey(target);
  const note = useNote(target.engagementId, target.hostId);
  const ruledOutQ = useRuledOut(target.engagementId);
  const ruledOut = useMemo(() => (ruledOutQ.data ?? []).filter((r) => r.hostId === target.hostId), [ruledOutQ.data, target.hostId]);
  const pending = useNotesStore((s) => s.pending[key]);
  const error = useNotesStore((s) => s.errors[key]);
  const edit = useNotesStore((s) => s.edit);
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const ref = textRef ?? ownRef;
  // Another note, or the editor going away: what's pending saves now rather than on the autosave timer.
  useEffect(() => () => flushQuietly(), [key]);

  const body = pending?.body ?? note.data?.body ?? "";
  const isPrivate = pending?.private ?? note.data?.private ?? false;
  const privateRef = useRef(isPrivate);
  useEffect(() => {
    privateRef.current = isPrivate;
  });
  const [closing, setClosing] = useState<Closing | null>(null);
  const ready = note.data !== undefined || pending !== undefined;
  useSurfaceShortcuts("Notes", NOTES_HINTS);
  // While `?x` holds the popover, the note shows the typed `x`; only the store's text is ever saved.
  const shown = closing?.from === "typed" ? withTypedMark(body, closing.line) : body;
  // Where the caret goes once the popover is gone, set in the render that removes the `x`.
  const caretAfter = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = caretAfter.current;
    const ta = ref.current;
    if (at === null || !ta) return;
    caretAfter.current = null;
    ta.focus();
    ta.setSelectionRange(at, at);
  });

  const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    const next = ta.value;
    // Only a typed key acts, as VS Code's auto-closing pairs and format-on-type do: a paste or an undo that puts a + or
    // an x after a "?" stays text.
    const typedKey = (e.nativeEvent as InputEvent).inputType === "insertText";
    const typed = closing || !typedKey ? null : typedClose(body, next);
    // Typing in the note while `?x` holds the popover gives up on that close: the note's text, `x` included, wins.
    if (closing?.from === "typed") setClosing(null);
    if (!typed) {
      edit(target, next, isPrivate);
      return;
    }
    if (typed.outcome === "panned") {
      // ?+ closes it on the spot: "? …" becomes "✓ …", the caret where it was before the key, after the mark.
      const closed = closeThread(body, typed.line, "panned");
      edit(target, closed, isPrivate);
      ta.value = closed;
      ta.setSelectionRange(typed.mark + 1, typed.mark + 1);
      return;
    }
    // ?x opens the popover under the line at the caret, Dead end selected. The caret is measured once: the popover is
    // re-placed every frame, and only the textarea's box and scroll can change while it is open.
    const caret = textareaCaretOffset(ta, typed.mark + 2);
    setClosing({
      line: typed.line,
      text: typed.text,
      outcome: "dead",
      // contextElement: the textarea's scroll ancestors move the popover; the popover follows its own scroll too.
      anchor: { getBoundingClientRect: () => textareaCaretRect(ta, caret), contextElement: ta },
      from: "typed",
      mark: typed.mark,
    });
  };

  const onClosingDone = (how: ClosingDone) => {
    if (!closing) return;
    setClosing(null);
    // A click or focus outside keeps focus where it went. Typed: back in the note right after the mark ("?" again on
    // Esc, "✗" once closed). From the button: back on it, or in the note when the closed thread took its button away.
    if (how === "dismissed") return;
    if (closing.from === "typed") caretAfter.current = closing.mark + 1;
    else if (how === "cancelled" && closing.button.isConnected) closing.button.focus();
    else ref.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // ⌘/ on any layout: the character "/" (some layouts need Shift for it), or the physical key where US keyboards
    // have "/" (Canadian CSA types "é" there). Shift on that physical key is ⌘?, left to macOS Help.
    if (!matches(SHORTCUTS.toggleThread, e)) return;
    const ta = e.currentTarget;
    if (ta.readOnly) return;
    e.preventDefault();
    const text = ta.value;
    const line = text.slice(0, ta.selectionStart).split("\n").length - 1;
    const next = toggleThreadPrefix(text, line);
    const delta = next.length - text.length;
    const lineStart = text.split("\n").slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    const caret = Math.max(lineStart, ta.selectionStart + delta);
    edit(target, next, privateRef.current);
    // Set the DOM value too so the caret survives the controlled re-render (same value, no reset).
    ta.value = next;
    ta.setSelectionRange(caret, caret);
  };

  return (
    <div
      className={cx(
        "note-editor",
        page && "note-editor--page",
        // Threads and ruled-out items (when any), the text, then the footer: the text takes the slack.
        (openThreads(body).length > 0 || ruledOut.length > 0) && "note-editor--lists",
        className,
      )}
    >
      {(openThreads(body).length > 0 || ruledOut.length > 0) && (
        <div className="note-editor__lists">
          <ThreadsList
            body={body}
            onClose={(line, text, button) => setClosing({ line, text, outcome: "panned", anchor: button, from: "button", button })}
          />
          <RuledOutList items={ruledOut} />
        </div>
      )}
      <Textarea
        ref={ref}
        mono
        aria-label="Notes"
        placeholder="Raw Markdown. Start a line with ? to open a thread."
        value={shown}
        readOnly={!ready}
        {...NO_TEXT_SERVICES}
        onChange={onChange}
        onKeyDown={onKeyDown}
        className="note-editor__text"
      />
      <div className="note-editor__footer">
        {note.isError && !pending && (
          <ErrorState
            title="Couldn't load these notes"
            hint="Retry. If it keeps failing, lock and unlock Raven."
            onRetry={() => void note.refetch()}
            detail={RavenError.from(note.error).message}
          />
        )}
        {error && (
          <p role="alert" className="note-editor__error">
            {error}. Your text is still here; it saves again when you type or close.
          </p>
        )}
        <div className="note-editor__status-row">
          <Toggle on={isPrivate} onChange={(on) => edit(target, body, on)} disabled={!ready} size={page ? "sm" : undefined}>
            Private
          </Toggle>
          <span className="note-editor__status" aria-live="polite">
            {error ? "" : pending ? "Saving…" : note.data && note.data.updatedAt > 0 ? "Saved" : ""}
          </span>
        </div>
      </div>
      <CloseThreadPopover
        thread={closing}
        target={target}
        saved={{ body: note.data?.body ?? "", private: note.data?.private ?? false }}
        onDone={onClosingDone}
      />
    </div>
  );
}
