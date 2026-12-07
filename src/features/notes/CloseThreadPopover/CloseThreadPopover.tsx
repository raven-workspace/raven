import * as Popover from "@radix-ui/react-popover";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { closeThread, openThreads } from "../../../engines/notes/threads";
import { api } from "../../../lib/api";
import { useEscapeWhile } from "../../../lib/keys";
import { storeChanged } from "../../../lib/storeChange";
import { RavenError } from "../../../types/errors";
import { Button, Input, Switch } from "../../../ui/index";
import { ToggleGroup, ToggleGroupItem } from "../../../ui/shadcn/toggle-group";
import { flushNotes, noteKey, sessionGeneration, useNotesStore, type NoteTarget } from "../useNotesStore";
import "./CloseThreadPopover.scss";

export type ThreadOutcome = "panned" | "dead";
export type ClosingDone = "closed" | "cancelled" | "dismissed";

/** Anything the popover can sit under: the Close button, or the caret's line in the note. */
export interface Measurable {
  getBoundingClientRect(): DOMRect;
  /** The element a virtual anchor sits in (the note's textarea), so the popover follows when it scrolls. */
  contextElement?: Element;
}

export interface ClosingThread {
  line: number;
  text: string;
  /** The outcome selected on opening: Panned out from the Close button, Dead end from `?x`. */
  outcome: ThreadOutcome;
  /** What it opens under. */
  anchor: Measurable;
}

/**
 * Closing a thread (design §2.8): a small popover, never a modal, under what opened it, so the note stays in view
 * around it. Panned out, or Dead end with a required reason (which becomes a ruled-out item). ↩ submits; Esc or a click
 * outside cancels. The line is rewritten through the notes store like typed text, and the ruled-out item is created
 * only after that save succeeded.
 */
export function CloseThreadPopover({
  thread,
  target,
  saved,
  onDone,
}: {
  thread: ClosingThread | null;
  target: NoteTarget;
  /** The note as shown in the panel when no unsaved text exists. */
  saved: { body: string; private: boolean };
  /** `closed` once the line is rewritten (and its ruled-out item created); `cancelled` on Esc; `dismissed` by a click
   *  or focus outside, which keeps focus where it went. */
  onDone: (how: ClosingDone) => void;
}) {
  // Radix reads the anchor through a ref-shaped object; a new one per thread.
  const anchor = useMemo(() => ({ current: thread?.anchor ?? null }), [thread]);
  useEscapeWhile(thread !== null, () => onDone("cancelled"));
  return (
    <Popover.Root open={thread !== null} onOpenChange={(o) => !o && onDone("dismissed")} modal={false}>
      <Popover.Anchor virtualRef={anchor as RefObject<Measurable>} />
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          // Anchored inside a scrolling textarea, the popover is re-placed every frame: floating-ui watches the scroll
          // of the anchor's ancestors, never of the textarea itself.
          updatePositionStrategy={thread?.anchor.contextElement ? "always" : "optimized"}
          aria-label={thread ? `Close thread: ${thread.text}` : undefined}
          // Focus lands in Reason on Dead end; on Panned out, on the chosen segment (Radix's first tab stop).
          onOpenAutoFocus={(e) => {
            const reason = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>("input");
            if (reason) {
              e.preventDefault();
              reason.focus();
            }
          }}
          // The editor puts focus back itself: on the Close button, or in the note at the line's "?".
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="close-thread"
        >
          {thread && (
            <Body key={`${thread.line}:${thread.text}`} thread={thread} target={target} saved={saved} onClosed={() => onDone("closed")} />
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Body({
  thread,
  target,
  saved,
  onClosed,
}: {
  thread: ClosingThread;
  target: NoteTarget;
  saved: { body: string; private: boolean };
  onClosed: () => void;
}) {
  const [outcome, setOutcome] = useState<ThreadOutcome>(thread.outcome);
  const [reason, setReason] = useState("");
  const [isPrivate, setIsPrivate] = useState(useNotesStore.getState().pending[noteKey(target)]?.private ?? saved.private);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  // Set once the closed line is in the pending text (before its save), so a retry skips the rewrite: it re-flushes,
  // then repeats the ruled-out create.
  const [rewritten, setRewritten] = useState(false);
  const dead = outcome === "dead";
  const valid = !dead || reason.trim() !== "";

  const reasonRef = useRef<HTMLInputElement>(null);

  async function submit() {
    if (busy) return;
    // Reason is required: Close ↩ stays as drawn (accent), and an empty Reason takes focus instead.
    if (!valid) {
      reasonRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    const gen = sessionGeneration();
    try {
      if (!rewritten) {
        const key = noteKey(target);
        const cached = useNotesStore.getState().pending[key];
        const base = cached?.body ?? saved.body;
        const priv = cached?.private ?? saved.private;
        if (!openThreads(base).some((t) => t.line === thread.line && t.text === thread.text)) {
          setError("That line changed. Press Esc and try again.");
          return;
        }
        useNotesStore.getState().edit(target, closeThread(base, thread.line, outcome), priv);
        // The pending body now holds the closed line: from here a retry only re-flushes.
        setRewritten(true);
      }
      try {
        await flushNotes();
      } catch (e) {
        setError(`Couldn't save the note: ${RavenError.from(e).message}. Your reason is kept; try again.`);
        return;
      }
      if (gen !== sessionGeneration()) return; // locked meanwhile: nothing more is written
      if (dead) {
        try {
          const item = await api.ruledOutCreate({
            engagementId: target.engagementId,
            hostId: target.hostId,
            text: thread.text,
            reason: reason.trim(),
            private: isPrivate,
          });
          void storeChanged(qc, { entity: "ruledOut", id: item.id, change: "created" });
        } catch (e) {
          setError(`The line is already marked ✗ in your notes, but the ruled-out item wasn't created: ${RavenError.from(e).message}`);
          return;
        }
      }
      onClosed();
    } finally {
      setBusy(false);
    }
  }

  // ↩ submits from anywhere in the popover, the segments and the Private switch included (buttons would take it as a
  // click otherwise).
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  };

  return (
    <form
      className="close-thread__form"
      onKeyDown={onKeyDown}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="close-thread__row">
        <ToggleGroup
          type="single"
          aria-label="Outcome"
          value={outcome}
          disabled={rewritten}
          onValueChange={(v) => {
            if (v === "panned" || v === "dead") setOutcome(v);
          }}
          className="close-thread__outcome"
        >
          <ToggleGroupItem value="panned">Panned out</ToggleGroupItem>
          <ToggleGroupItem value="dead">Dead end</ToggleGroupItem>
        </ToggleGroup>
        <span aria-hidden className="close-thread__esc">Esc</span>
      </div>
      {/* Panned out has no Reason: Close ↩ keeps its place at the row's end. */}
      <div className="close-thread__row">
        {dead && (
          <Input
            ref={reasonRef}
            aria-label="Reason"
            aria-required
            placeholder="Why it's ruled out"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="close-thread__reason"
          />
        )}
        <Button type="submit" size="sm" variant="primary" disabled={busy} className="close-thread__submit">
          Close ↩
        </Button>
      </div>
      {dead && <Switch size="sm" on={isPrivate} onChange={setIsPrivate} label="Private" className="close-thread__private" />}
      {error && (
        <p role="alert" className="close-thread__error">
          {error}
        </p>
      )}
    </form>
  );
}
