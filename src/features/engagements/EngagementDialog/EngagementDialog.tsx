import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router";
import { api } from "../../../lib/api";
import type { Engagement, EngagementInput, EngagementKind } from "../../../types/engagement";
import { dropPendingNotes } from "../../notes/useNotesStore";
import { Button, Dialog, Field, Input, Textarea } from "../../../ui/index";
import {
  DEFAULT_TIMEBOX_MINUTES,
  fromDateInput,
  fromDateTimeInput,
  parseScope,
  toDateInput,
  toDateTimeInput,
} from "../format";
import { engagementDeleted, engagementSaved } from "../queries";
import { EngagementFolderRow } from "../EngagementFolderRow/EngagementFolderRow";
import { StoredFiles } from "../StoredFiles/StoredFiles";
import { RavenError } from "../../../types/errors";
import { seedScopeSegments } from "../../network/seedScopeSegments";
import { reportError } from "../../../lib/lockSignal";
import "./EngagementDialog.scss";
import { useEditorTabsStore } from "../../workspace/useEditorTabsStore";
import { useMapViewStore } from "../../network/useMapViewStore";

const KINDS: { value: EngagementKind; label: string }[] = [
  { value: "exam-sim", label: "Exam sim" },
  { value: "lab", label: "Lab" },
  { value: "client", label: "Client" },
];

type FieldName =
  | "name"
  | "kind"
  | "client"
  | "subLabel"
  | "scopeCidrs"
  | "domain"
  | "startsAt"
  | "endsAt"
  | "timeboxStart"
  | "timeboxMinutes";

interface Draft {
  name: string;
  kind: EngagementKind;
  client: string;
  subLabel: string;
  startsAt: string;
  endsAt: string;
  scope: string;
  domain: string;
  timeboxStart: string;
  hours: string;
  minutes: string;
}

function draftFrom(e: Engagement | undefined): Draft {
  const tb = e?.timeboxMinutes ?? DEFAULT_TIMEBOX_MINUTES;
  return {
    name: e?.name ?? "",
    kind: e?.kind ?? "exam-sim",
    client: e?.client ?? "",
    subLabel: e?.subLabel ?? "",
    startsAt: toDateInput(e?.startsAt ?? null),
    endsAt: toDateInput(e?.endsAt ?? null),
    scope: e?.scopeCidrs.join("\n") ?? "",
    domain: e?.domain ?? "",
    timeboxStart: toDateTimeInput(e?.timeboxStart ?? null),
    hours: String(Math.floor(tb / 60)),
    minutes: String(tb % 60),
  };
}

/**
 * Duplicate as new… (design §4.6): a new engagement filled from another, for a retake. It copies the kind, client,
 * sub-label, scope and timebox length, and names it "<name> copy"; nothing else (no dates, domain or timebox start, and
 * none of its hosts, log, notes, findings or credentials, which a new engagement never has).
 */
function duplicateDraft(e: Engagement): Draft {
  const blank = draftFrom(undefined);
  const copy = draftFrom(e);
  return {
    ...blank,
    name: `${e.name} copy`,
    kind: copy.kind,
    client: copy.client,
    subLabel: copy.subLabel,
    scope: copy.scope,
    hours: copy.hours,
    minutes: copy.minutes,
  };
}

/** An empty date field shows its format ("yyyy-mm-dd") as the placeholder colour, not as a value. */
const emptyDate = (v: string) => (v === "" ? "engagement-dialog__empty-date" : undefined);

const orNull = (s: string) => (s.trim() === "" ? null : s.trim());
const sentence = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/**
 * Builds the input. A date the user didn't touch keeps its stored value, so
 * editing doesn't round a timestamp to the minute (or day).
 */
function toInput(
  d: Draft,
  initial: Draft,
  e: Engagement | undefined,
): EngagementInput | { error: FieldName; msg: string } {
  const keep = <T,>(key: keyof Draft, stored: T | null | undefined, parse: (v: string) => T | null): T | null =>
    e && d[key] === initial[key] ? (stored ?? null) : parse(d[key]);

  const exam = d.kind === "exam-sim";
  let timeboxMinutes: number | null = null;
  if (exam) {
    const h = d.hours.trim() === "" ? 0 : Number(d.hours);
    const m = d.minutes.trim() === "" ? 0 : Number(d.minutes);
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0 || m > 59) {
      return { error: "timeboxMinutes", msg: "Use whole hours and 0–59 minutes" };
    }
    timeboxMinutes = h * 60 + m;
  }
  return {
    name: d.name.trim(),
    kind: d.kind,
    client: d.kind === "client" ? orNull(d.client) : null,
    subLabel: orNull(d.subLabel),
    scopeCidrs: parseScope(d.scope),
    domain: orNull(d.domain),
    startsAt: keep("startsAt", e?.startsAt, fromDateInput),
    endsAt: keep("endsAt", e?.endsAt, fromDateInput),
    timeboxStart: exam ? keep("timeboxStart", e?.timeboxStart, fromDateTimeInput) : null,
    timeboxMinutes,
  };
}

/** Exam sim / Lab / Client, as a radio group of joined buttons. */
function KindPicker({
  value,
  onChange,
  labelId,
}: {
  value: EngagementKind;
  onChange: (k: EngagementKind) => void;
  labelId: string;
}) {
  const move = (e: KeyboardEvent, i: number) => {
    const d =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = KINDS[(i + d + KINDS.length) % KINDS.length]!;
    onChange(next.value);
    const group = (e.currentTarget as HTMLElement).parentElement;
    group?.querySelector<HTMLElement>(`[data-kind="${next.value}"]`)?.focus();
  };
  return (
    <div role="radiogroup" aria-labelledby={labelId} className="kind-picker">
      {KINDS.map((k, i) => {
        const on = k.value === value;
        return (
          <button
            key={k.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-kind={k.value}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(k.value)}
            onKeyDown={(e) => move(e, i)}
            // The same selected segment as the shared ToggleGroup: accent text on a faint accent wash (aria-checked).
            className="kind-picker__option"
          >
            {k.label}
          </button>
        );
      })}
    </div>
  );
}

/** Short context. The example is the placeholder, so the field costs one line. */
function SubLabel({ value, onChange, error }: { value: string; onChange: (v: string) => void; error: string | undefined }) {
  return (
    <Field label="Sub-label" error={error}>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="AD + 3 standalone, assumed breach" />
    </Field>
  );
}

export interface EngagementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this engagement; create when absent. */
  engagement?: Engagement;
  /** Create, filled from this engagement (Duplicate as new…, design §4.6), with the name selected. */
  duplicateOf?: Engagement;
  /** Radix's focus return on close, for a dialog opened from something other than a trigger (an actions menu). */
  onCloseAutoFocus?: (e: Event) => void;
}

export function EngagementDialog({ open, onOpenChange, engagement, duplicateOf, onCloseAutoFocus }: EngagementDialogProps) {
  // Mounted only while open, so every open starts from a fresh draft.
  if (!open) return null;
  return (
    <EngagementForm
      engagement={engagement}
      duplicateOf={duplicateOf}
      onCloseAutoFocus={onCloseAutoFocus}
      onClose={() => onOpenChange(false)}
    />
  );
}

function EngagementForm({
  engagement,
  duplicateOf,
  onCloseAutoFocus,
  onClose,
}: {
  engagement: Engagement | undefined;
  duplicateOf: Engagement | undefined;
  onCloseAutoFocus: ((e: Event) => void) | undefined;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [initial] = useState(() => (duplicateOf && !engagement ? duplicateDraft(duplicateOf) : draftFrom(engagement)));
  // A duplicate's name ("<name> copy") is selected when the dialog first focuses it, ready to be typed over.
  const selectName = useRef(!engagement && !!duplicateOf);
  const [d, setD] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<FieldName | "form", string>>>({});
  const [deleting, setDeleting] = useState(false);
  const kindLabelId = useId();
  const durationId = useId();
  const formId = useId();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));

  const save = useMutation({
    mutationFn: (input: EngagementInput) =>
      engagement ? api.engagementUpdate(engagement.id, input) : api.engagementCreate(input),
    onSuccess: (saved) => {
      // The scope may add hosts: the staleness map knows.
      void engagementSaved(qc, saved, engagement ? "saved" : "created");
      // Its labelled ranges ("10.0.10.0/24 # internal") set their subnets' segments, once.
      void seedScopeSegments(qc, saved.id, d.scope).catch(reportError);
      onClose();
    },
    onError: (err) => {
      const field = RavenError.from(err).field;
      const msg = sentence(err.message);
      setErrors(field ? { [field === "scope" ? "scopeCidrs" : field]: msg } : { form: msg });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (save.isPending) return;
    if (d.name.trim() === "") {
      setErrors({ name: "Give it a name" });
      return;
    }
    const input = toInput(d, initial, engagement);
    if ("error" in input) {
      setErrors({ [input.error]: input.msg });
      return;
    }
    setErrors({});
    save.mutate(input);
  }

  const exam = d.kind === "exam-sim";
  const err = (f: FieldName) => errors[f];
  // Errors for fields this kind hides would be invisible: show them as form errors.
  const hidden =
    (!exam && (errors.timeboxStart || errors.timeboxMinutes)) || (d.kind !== "client" && errors.client) || errors.kind;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={engagement ? "Edit engagement" : "New engagement"}
      size="lg"
      {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      footer={
        <>
          {engagement && (
            <Button variant="quiet-danger" className="engagement-dialog__delete" onClick={() => setDeleting(true)}>
              Delete engagement
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" disabled={save.isPending}>
            {engagement ? "Save" : "Create engagement"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="engagement-dialog__form">
        <Field label="Name" error={err("name")}>
          <Input
            autoFocus
            value={d.name}
            onChange={(e) => set("name", e.target.value)}
            onFocus={(e) => {
              if (!selectName.current) return;
              selectName.current = false;
              e.currentTarget.select();
            }}
            placeholder="Mock exam"
          />
        </Field>

        <div className="engagement-dialog__pair engagement-dialog__pair--kind">
          <div className="engagement-dialog__group">
            <span id={kindLabelId} className="engagement-dialog__group-label">
              Kind
            </span>
            <KindPicker value={d.kind} onChange={(k) => set("kind", k)} labelId={kindLabelId} />
          </div>
          {d.kind === "client" ? (
            <Field label="Client" error={err("client")}>
              <Input value={d.client} onChange={(e) => set("client", e.target.value)} placeholder="Acme Corp" />
            </Field>
          ) : (
            <SubLabel value={d.subLabel} onChange={(v) => set("subLabel", v)} error={err("subLabel")} />
          )}
        </div>

        {d.kind === "client" && (
          <SubLabel value={d.subLabel} onChange={(v) => set("subLabel", v)} error={err("subLabel")} />
        )}

        {exam && (
          <div className="engagement-dialog__pair engagement-dialog__pair--timebox">
            <Field label="Timebox start" hint="Leave empty until you start" error={err("timeboxStart")}>
              <Input
                type="datetime-local"
                mono
                className={emptyDate(d.timeboxStart)}
                value={d.timeboxStart}
                onChange={(e) => set("timeboxStart", e.target.value)}
              />
            </Field>
            <div role="group" aria-labelledby={durationId} className="engagement-dialog__group">
              <span id={durationId} className="engagement-dialog__group-label">
                Duration
              </span>
              <div className="engagement-dialog__duration">
                <div className="engagement-dialog__number">
                  <Input
                    type="number"
                    mono
                    min={0}
                    aria-label="Hours"
                    aria-invalid={err("timeboxMinutes") ? true : undefined}
                    value={d.hours}
                    onChange={(e) => set("hours", e.target.value)}
                  />
                </div>
                <span className="engagement-dialog__unit">h</span>
                <div className="engagement-dialog__number">
                  <Input
                    type="number"
                    mono
                    min={0}
                    max={59}
                    aria-label="Minutes"
                    aria-invalid={err("timeboxMinutes") ? true : undefined}
                    value={d.minutes}
                    onChange={(e) => set("minutes", e.target.value)}
                  />
                </div>
                <span className="engagement-dialog__unit">m</span>
              </div>
              {err("timeboxMinutes") && <p className="engagement-dialog__error">{err("timeboxMinutes")}</p>}
            </div>
          </div>
        )}

        <div className="engagement-dialog__pair engagement-dialog__pair--dates">
          <Field label="Start date" error={err("startsAt")}>
            <Input type="date" mono className={emptyDate(d.startsAt)} value={d.startsAt} onChange={(e) => set("startsAt", e.target.value)} />
          </Field>
          <Field label="End date" error={err("endsAt")}>
            <Input type="date" mono className={emptyDate(d.endsAt)} value={d.endsAt} onChange={(e) => set("endsAt", e.target.value)} />
          </Field>
        </div>

        <div className="engagement-dialog__pair engagement-dialog__pair--scope">
          <Field label="Scope" hint="One CIDR or IP per line" error={err("scopeCidrs")}>
            <Textarea
              mono
              rows={3}
              value={d.scope}
              onChange={(e) => set("scope", e.target.value)}
              placeholder={"10.10.61.0/24\n10.10.10.5"}
            />
          </Field>
          <Field label="Domain" error={err("domain")}>
            <Input mono value={d.domain} onChange={(e) => set("domain", e.target.value)} placeholder="mock.exam" />
          </Field>
        </div>

        {engagement && <EngagementFolderRow engagementId={engagement.id} />}
        {engagement && <StoredFiles engagementId={engagement.id} />}

        {(errors.form || hidden) && <p className="engagement-dialog__error">{errors.form ?? hidden}</p>}
      </form>
      {engagement && deleting && (
        <DeleteDialog engagement={engagement} onClose={() => setDeleting(false)} />
      )}
    </Dialog>
  );
}

/** The confirm step: typing the name is the guard. Deleting leaves for the dashboard. */
function DeleteDialog({ engagement: e, onClose }: { engagement: Engagement; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const del = useMutation({
    mutationFn: () => api.engagementDelete(e.id),
    onSuccess: () => {
      // Its notes are gone: unsaved text for them can never be saved.
      dropPendingNotes(e.id);
      // And its editor tabs: their stored route ids would never be read again.
      useEditorTabsStore.getState().forget(e.id);
      // And its network map's view.
      useMapViewStore.getState().forget(e.id);
      void navigate("/");
      void engagementDeleted(qc, e.id);
    },
  });
  const match = typed === e.name;
  const confirm = () => match && !del.isPending && del.mutate();

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Delete engagement"
      description="This removes it and everything in it. It can't be undone; backups still hold older copies."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={!match || del.isPending} onClick={confirm}>
            Delete engagement
          </Button>
        </>
      }
    >
      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          confirm();
        }}
      >
        <Field
          label={
            <>
              Type the engagement name to confirm: <span className="engagement-dialog__confirm-name">{e.name}</span>
            </>
          }
          error={del.isError ? del.error.message : undefined}
        >
          <Input
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(ev) => setTyped(ev.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}
