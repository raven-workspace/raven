import { ArrowCounterClockwise, Check as CheckIcon, Circle, WarningCircle } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { groupChecks, type Check, type CheckGroup, type FlagKind } from "../../../engines/report/index";
import { cx } from "../../../lib/cx";
import { Button, Disclosure, IconButton, labelClass, Toggle, Tooltip } from "../../../ui/index";
import "./ReportChecklist.scss";

/** A check's one-press fix, offered under it (a long block's "Move to appendix"). */
export interface CheckAction {
  label: string;
  /** What pressing it does, when its label alone doesn't say: a line above the action. */
  note?: string;
  run(): void;
}

/**
 * The open target's checks, in plain words, one line per kind: several checks of a kind read as a count ("12 steps
 * have no explanation") and each click on the row takes the page to the next of them. The picked check
 * shows which one it is, its fix (in a disclosure), its one-press action and Dismiss (a false positive) under its row.
 */
export function CheckList({
  checks,
  onPick,
  actionFor,
  onDismiss,
}: {
  checks: Check[];
  onPick(check: Check): void;
  actionFor?(check: Check): CheckAction | undefined;
  /** Takes checks off the list (a false positive), by id. */
  onDismiss?(ids: string[]): void;
}) {
  const [picked, setPicked] = useState<{ key: string; at: number } | null>(null);
  const [fixOpen, setFixOpen] = useState(false);
  if (checks.length === 0) {
    return (
      <ul aria-label="Checks" className="check-list">
        <li className="check-list__empty">
          <CheckIcon aria-label="pass" className="check-list__icon check-list__icon--pass" />
          <span>Nothing to do on this tab</span>
        </li>
      </ul>
    );
  }
  const groups = groupChecks(checks);
  const pick = (g: CheckGroup) => {
    const at = picked?.key === g.key ? (picked.at + 1) % g.checks.length : 0;
    setPicked({ key: g.key, at });
    setFixOpen(false);
    onPick(g.checks[at]);
  };
  return (
    <ul aria-label="Checks" className="check-list">
      {groups.map((g) => {
        const isPicked = picked?.key === g.key;
        // The group may have shrunk since the pick (a step got its explanation): stay inside it.
        const at = isPicked ? Math.min(picked.at, g.checks.length - 1) : 0;
        const check = g.checks[at];
        const action = isPicked ? actionFor?.(check) : undefined;
        const many = g.checks.length > 1;
        // The picked check in full: always for a single one (its row is the short wording), and for a group when its
        // checks' words differ ("22/tcp on lnx02 is untested."). A single check whose row already reads in full (a kind
        // with no short wording) isn't said twice.
        const sameAsRow = !many && check.text.replace(/\.$/, "") === g.text.replace(/\.$/, "");
        const ownText = (!many && !sameAsRow) || (many && g.checks.some((c) => c.text !== g.checks[0].text));
        return (
          <li key={g.key} className="check-list__item">
            <Tooltip content={g.full} side="left">
              <button
                type="button"
                onClick={() => pick(g)}
                className={cx("check-list__row", isPicked && "check-list__row--picked")}
              >
                {g.level === "fail" ? (
                  <WarningCircle aria-label="gap" className="check-list__icon check-list__icon--gap" />
                ) : (
                  <Circle aria-label="worth a look" className="check-list__icon check-list__icon--look" />
                )}
                <span className="check-list__text">{g.text}</span>
              </button>
            </Tooltip>
            {isPicked && (
              <div className="check-list__detail">
                {many && <span className="check-list__count">{`${at + 1} of ${g.checks.length}`}</span>}
                {ownText && <span>{check.text}</span>}
                {check.fix && (
                  <Disclosure label="Fix" open={fixOpen} onOpenChange={setFixOpen}>
                    <code className="check-list__fix">{check.fix}</code>
                  </Disclosure>
                )}
                {action?.note && <span>{action.note}</span>}
                {(action || onDismiss) && (
                  <div className="check-list__actions">
                    {action && (
                      <Button size="sm" onClick={action.run}>
                        {action.label}
                      </Button>
                    )}
                    {onDismiss && (
                      <Button size="sm" onClick={() => onDismiss([check.id])}>
                        Dismiss
                      </Button>
                    )}
                    {onDismiss && many && (
                      <Button size="sm" onClick={() => onDismiss(g.checks.map((c) => c.id))}>
                        {`Dismiss all ${g.checks.length}`}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Per machine: which proof flags the target should have. Two toggles each; several machines are named, one per row. */
export function ExpectedFlags({
  machines,
  flagsOf,
  onChange,
}: {
  machines: { hostId: string; name: string }[];
  flagsOf(hostId: string): FlagKind[];
  onChange(hostId: string, flags: FlagKind[]): void;
}) {
  const many = machines.length > 1;
  const toggles = (m: { hostId: string; name: string }) => {
    const flags = flagsOf(m.hostId);
    const set = (kind: FlagKind, on: boolean) =>
      onChange(m.hostId, (["local", "proof"] as FlagKind[]).filter((k) => (k === kind ? on : flags.includes(k))));
    return (
      <>
        <Toggle size="sm" on={flags.includes("local")} onChange={(on) => set("local", on)} aria-label={`${m.name} local.txt`}>
          local.txt
        </Toggle>
        <Toggle size="sm" on={flags.includes("proof")} onChange={(on) => set("proof", on)} aria-label={`${m.name} proof.txt`}>
          proof.txt
        </Toggle>
      </>
    );
  };
  // One machine: the label, then its two toggles at the right. Several: the label on its own line, then a row each.
  return (
    <div role="group" aria-label="Expected flags" className={cx("expected-flags", many && "expected-flags--many")}>
      <span className="expected-flags__label">Expected flags</span>
      {many
        ? machines.map((m) => (
            <div key={m.hostId} className="expected-flags__machine">
              <span className="expected-flags__name" title={m.name}>
                {m.name}
              </span>
              {toggles(m)}
            </div>
          ))
        : machines[0] && toggles(machines[0])}
    </div>
  );
}

/** The report checklist's region inside `root` (the evidence column or its drawer). */
const checklistIn = (root: ParentNode | null) => root?.querySelector<HTMLElement>('section[aria-label="To do"]') ?? null;

/** Moves focus to the report checklist in `root`: its first check, else the list itself. Returns whether it found it. */
export function focusChecklist(root: ParentNode | null): boolean {
  const region = checklistIn(root);
  if (!region) return false;
  (region.querySelector<HTMLElement>('[aria-label="Checks"] button') ?? region).focus();
  return true;
}

/**
 * The report checklist (design spec §5.7; the app labels it "To do"), always in view at the top of the evidence column: the head with the tab's gap
 * count, its checks in plain words, the ones the owner dismissed (folded, each can come back), and a target's expected
 * flags. A check click takes the page to its block. The status strip's To do and a tab's "N to do" move focus here.
 */
export function ReportChecklist({
  checks,
  flags,
  onPick,
  actionFor,
  dismissed = [],
  onDismiss,
  onRestore,
}: {
  checks: Check[];
  /** The tab's checks the owner dismissed, listed apart (folded) with a way back. */
  dismissed?: Check[];
  onDismiss?(ids: string[]): void;
  onRestore?(ids: string[]): void;
  /** A target's expected flags, set per machine. */
  flags?: ReactNode;
  onPick(check: Check): void;
  actionFor?(check: Check): CheckAction | undefined;
}) {
  const [dismissedOpen, setDismissedOpen] = useState(false);
  // Gaps only: a worth-a-look check is listed but not counted, as the tab's "N to do".
  const gaps = checks.filter((c) => c.level === "fail").length;
  return (
    <section aria-label="To do" tabIndex={-1} className="report-checklist">
      <div className="report-checklist__head">
        <h2 className={labelClass}>To do</h2>
        {gaps > 0 && <span className="report-checklist__count">{gaps}</span>}
      </div>
      <CheckList checks={checks} onPick={onPick} actionFor={actionFor} onDismiss={onDismiss} />
      {dismissed.length > 0 && onRestore && (
        <Disclosure label="Dismissed" count={dismissed.length} open={dismissedOpen} onOpenChange={setDismissedOpen}>
          <ul aria-label="Dismissed checks" className="check-list">
            {dismissed.map((c) => (
              <li key={c.id} className="report-checklist__dismissed-item">
                <span aria-hidden />
                <span className="report-checklist__dismissed-text">{c.text}</span>
                <IconButton icon={ArrowCounterClockwise} label="Bring back" onClick={() => onRestore([c.id])} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {flags}
    </section>
  );
}
