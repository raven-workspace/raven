import { useEffect, useRef, useState, type ReactNode } from "react";
import { DA_COVER_LABEL, isCoverMarked, type ChecklistGoal } from "../../../engines/checklist/index";
import { useLibrary } from "../../../engines/library/store";
import type { ChecklistStatus, ItemState } from "../../../types/checklist";
import { ArrowSquareOut, CaretRightIcon, CheckCircleIcon, CircleIcon, MinusCircleIcon, type Icon, type IconWeight } from "@phosphor-icons/react";
import { cx } from "../../../lib/cx";
import { Button, CARET_TURN, ChipSet, Collapse, Disclosure, IconButton, Textarea, Tooltip, fieldLabelClass } from "../../../ui/index";
import { useArsenalStore } from "../../arsenal/useArsenalStore";
import { CommandList } from "../CommandList/CommandList";
import type { FilledCommand } from "../../commands/filledCommand";
import { FileChip } from "../FileChip/FileChip";
import { PortChip } from "../PortChip/PortChip";
import { EvidenceLinks, type EvidenceLink } from "../EvidenceLinks/EvidenceLinks";
import "./GoalRow.scss";

export type { FilledCommand, EvidenceLink };

/** What each status draws, says, and becomes on a click and an ⌥-click (design spec §2.2). */
const STATUS: Record<ChecklistStatus, { icon: Icon; weight: IconWeight; name: string; spoken: string; hint: string; click: ChecklistStatus; altClick: ChecklistStatus }> = {
  todo: { icon: CircleIcon, weight: "regular", name: "To do", spoken: "to do. Mark done", hint: "click to mark done, ⌥-click for N/A", click: "done", altClick: "na" },
  done: { icon: CheckCircleIcon, weight: "fill", name: "Done", spoken: "done. Mark to do", hint: "click to mark to do, ⌥-click for N/A", click: "todo", altClick: "na" },
  na: { icon: MinusCircleIcon, weight: "regular", name: "N/A", spoken: "N/A. Mark to do", hint: "click to mark to do", click: "todo", altClick: "todo" },
};

/**
 * A step's status as one 28px button with an 18px icon: To do (Circle), Done (CheckCircle, filled, accent) or N/A
 * (MinusCircle). Click: To do ↔ Done. ⌥-click: N/A. Any click on an N/A step makes it To do. Space and ⌥-Space do the same.
 */
export function StatusButton({ title, status, onStatus }: { title: string; status: ChecklistStatus; onStatus: (status: ChecklistStatus) => void }) {
  const s = STATUS[status];
  const Glyph = s.icon;
  return (
    <Tooltip
      content={
        <>
          <span>{s.name}</span>
          <span className="goal-row__status-hint">{s.hint}</span>
        </>
      }
    >
      <button
        type="button"
        aria-label={`Status: ${title}: ${s.spoken}`}
        data-status={status}
        className="goal-row__status"
        onClick={(e) => onStatus(e.altKey ? s.altClick : s.click)}
        onKeyDown={(e) => {
          // ⌥-Space: the native Space activation carries no ⌥, so it is handled here and the activation cancelled.
          if (e.code !== "Space" || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          if (!e.repeat) onStatus(s.altClick);
        }}
      >
        <Glyph size={18} weight={s.weight} aria-hidden />
      </button>
    </Tooltip>
  );
}

export interface GoalRowProps {
  goal: Pick<ChecklistGoal, "id" | "title" | "why">;
  state: ItemState | undefined;
  commands: FilledCommand[];
  evidence: EvidenceLink[];
  /** Shown instead of the command list when exam rules removed every command. */
  emptyCommandsText?: string;
  /** Labels of domain credentials found since this goal was done. */
  newCredLabels?: string[];
  onStatus: (goalId: string, status: ChecklistStatus) => void;
  onNotes: (goalId: string, notes: string) => void;
  onOpenEntry?: (entryId: string) => void;
  /** The short name of the host the commands are filled for, for "Copied for <host>". */
  hostName?: string;
  /** Changes each time the row is asked for: it expands and scrolls into view. */
  focus?: number;
  children?: ReactNode;
}

/** One button per distinct Arsenal card behind a step's commands, and a way into the rest of the Arsenal. */
function CardLinks({ commands }: { commands: FilledCommand[] }) {
  const { cards } = useLibrary();
  const ids = [...new Set(commands.map((c) => c.cardId).filter((id): id is string => !!id))];
  if (ids.length === 0) return null;
  return (
    <ChipSet>
      {ids.map((id) => {
        const title = cards.find((c) => c.id === id)?.title ?? id;
        return (
          <Button key={id} size="sm" className="goal-row__card-link" title={`From card ${title}`} onClick={() => useArsenalStore.getState().openCard(id)}>
            <span className="goal-row__card-label">From card {title}</span>
            <ArrowSquareOut size={16} aria-hidden className="goal-row__card-icon" />
          </Button>
        );
      })}
      <Button size="sm" onClick={() => useArsenalStore.getState().openCard()}>More in Arsenal</Button>
    </ChipSet>
  );
}

/** "N new credentials since done" as a Disclosure with its count; the labels (never secrets) list one per line inside. */
function NewCredNotice({ labels }: { labels: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure label="New credentials since done" count={labels.length} open={open} onOpenChange={setOpen}>
      <ul className="goal-row__creds">
        {labels.map((l) => (
          <li key={l} title={l} className="goal-row__cred">{l}</li>
        ))}
      </ul>
    </Disclosure>
  );
}

export function GoalRow({ goal, state, commands, evidence, emptyCommandsText, newCredLabels, onStatus, onNotes, onOpenEntry, hostName, focus, children }: GoalRowProps) {
  const status = state?.status ?? "todo";
  const [open, setOpen] = useState(focus !== undefined || status === "todo");
  const [seenFocus, setSeenFocus] = useState(focus);
  if (focus !== seenFocus) {
    setSeenFocus(focus);
    if (focus !== undefined) setOpen(true);
  }
  const notes = state?.notes ?? "";
  const root = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focus === undefined) return;
    root.current?.scrollIntoView({ block: "start" });
  }, [focus]);
  const titleClass = status === "done" ? "goal-row__title--done" : status === "na" ? "goal-row__title--muted" : undefined;
  const cover = isCoverMarked(state);

  return (
    <li ref={root} data-goal-id={goal.id} data-status={status} className={cx("goal-row", cover && "goal-row--cover")}>
      <IconButton
        icon={CaretRightIcon}
        label={`${open ? "Collapse" : "Expand"} ${goal.title}`}
        aria-expanded={open}
        className={CARET_TURN}
        onClick={() => setOpen((o) => !o)}
      />
      <StatusButton title={goal.title} status={status} onStatus={(s) => onStatus(goal.id, s)} />
      <div data-testid="goal-title-col" className="goal-row__title-col">
        <span className={cx("goal-row__title", titleClass)}>{goal.title}</span>
      </div>
      {cover && <span className="goal-row__cover">{DA_COVER_LABEL}</span>}
      {status === "done" && newCredLabels && newCredLabels.length > 0 && (
        <div className="goal-row__wide"><NewCredNotice labels={newCredLabels} /></div>
      )}
      <Collapse open={open} className="goal-row__wide" contentClassName="goal-row__body">
          {goal.why && <p className="goal-row__text">{goal.why}</p>}
          {commands.length > 0 ? (
            <>
              <FileChip commands={commands} />
              <PortChip commands={commands} />
              <CommandList commands={commands} hostName={hostName ?? null} />
              <CardLinks commands={commands} />
            </>
          ) : (
            emptyCommandsText && <p className="goal-row__text">{emptyCommandsText}</p>
          )}
          {children}
          <div className="goal-row__notes">
            <span className={fieldLabelClass}>Notes</span>
            <Textarea
              key={notes}
              rows={2}
              aria-label={`Notes: ${goal.title}`}
              defaultValue={notes}
              onBlur={(e) => {
                if (e.currentTarget.value !== notes) onNotes(goal.id, e.currentTarget.value);
              }}
            />
          </div>
          <EvidenceLinks evidence={evidence} onOpen={(id) => onOpenEntry?.(id)} />
      </Collapse>
    </li>
  );
}
