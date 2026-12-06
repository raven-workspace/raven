import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { isValidOsid, printedDate, type ReportMeta } from "../../../engines/report/index";
import { cx } from "../../../lib/cx";
import type { Engagement } from "../../../types/engagement";
import type { Host } from "../../../types/host";
import type { Report, ReportPatch } from "../../../types/report";
import { Field, Input, labelClass } from "../../../ui/index";
import { fromDateTimeInput, toDateTimeInput } from "../../engagements/format";
import { COVER_STYLE } from "../editor/sheet";
import "../page.css";
import "./ReportDetails.scss";

/** The backend's cap on a details field (characters). */
const MAX_FIELD = 2000;

/** What a To do check asks the cover to focus: the first empty detail, the OSID, or a lab's host list. */
export type DetailsFocus = "details" | "osid" | "no-targets";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** A date as typed on the cover, stored as ISO when it reads as one ("2 December 2026", "2026-12-02"), else as typed. */
export function storedDate(value: string): string | undefined {
  const v = value.trim();
  if (v === "") return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(v);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  if (!m || month < 0 || Number(m[1]) < 1 || Number(m[1]) > 31) return v;
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

/** Today as the export prints it when the report has no date of its own. */
const today = () => {
  const d = new Date();
  return printedDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
};

/**
 * One value on the cover: a field that looks like the printed text, sized to it (16ch at least). The hidden copy of the
 * text beside the input gives the width, since WebKit has no `field-sizing`.
 */
function CoverInput({ className, value, placeholder, ...props }: InputHTMLAttributes<HTMLInputElement> & { value: string }) {
  return (
    <span className={cx("report-cover__field", className)} data-text={value || placeholder || ""}>
      <input {...props} value={value} placeholder={placeholder} maxLength={MAX_FIELD} spellCheck={false} className="report-cover__input" />
    </span>
  );
}

/**
 * Front matter's Details part: the PDF's cover page, edited where it prints (design spec §5.7, Details), with the
 * fields that don't print under it in an Ink form. Each field saves on blur. Local state is seeded once and never
 * re-synced, so a save's refetch can't discard typing in another field.
 */
export function ReportDetails({
  report,
  engagement,
  hosts,
  includedHostIds,
  onSave,
  focus,
  onFocused,
}: {
  report: Report;
  engagement: Engagement;
  hosts: Host[];
  /** The lab hosts in the report now (the stored pick, or the default: hosts with a flag). */
  includedHostIds: string[];
  onSave(patch: ReportPatch): void;
  /** A To do check picked for this part: the field it concerns takes focus, then `onFocused` clears the request. */
  focus?: DetailsFocus | null;
  onFocused?(): void;
}) {
  const meta = report.meta;
  const [name, setName] = useState(report.candidateName);
  const [email, setEmail] = useState(report.email);
  const [osid, setOsid] = useState(report.osid);
  const [title, setTitle] = useState(report.title);
  const [reportDate, setReportDate] = useState(printedDate(meta.reportDate) || today());
  const [examEnd, setExamEnd] = useState(toDateTimeInput(meta.examEndAt ?? null));
  const lab = engagement.kind === "lab";
  const osidTrimmed = osid.trim();
  const osidWrong = osidTrimmed !== "" && !isValidOsid(osidTrimmed);
  const coverRef = useRef<HTMLElement>(null);
  const hostsRef = useRef<HTMLFieldSetElement>(null);

  useEffect(() => {
    if (!focus) return;
    const cover = coverRef.current;
    const target =
      focus === "osid"
        ? cover?.querySelector<HTMLInputElement>("input[aria-label='OSID']")
        : focus === "no-targets"
          ? hostsRef.current?.querySelector<HTMLInputElement>("input")
          : cover?.querySelector<HTMLInputElement>("input[aria-invalid='true']");
    target?.focus();
    onFocused?.();
  }, [focus, onFocused]);

  const saveText = (key: "candidateName" | "email" | "osid" | "title", value: string) => {
    const v = value.trim();
    if (v !== report[key] && !(key === "title" && v === "")) onSave({ [key]: v });
  };
  /** Only the changed keys: the view merges them over the latest stored meta. */
  const saveMeta = (patch: Partial<ReportMeta>) => onSave({ meta: patch });
  /** Whether the date was typed in: today, shown while none is set, isn't saved until it is. */
  const dateEdited = useRef(false);
  const saveDate = () => {
    if (!dateEdited.current) return;
    dateEdited.current = false;
    const stored = storedDate(reportDate);
    if (stored !== (meta.reportDate || undefined) && (stored !== undefined || meta.reportDate)) saveMeta({ reportDate: stored });
    // With none set the export prints the day it runs, so the field shows today.
    if (stored === undefined) setReportDate(today());
  };
  const toggleHost = (id: string, on: boolean) => {
    const next = on ? [...includedHostIds, id] : includedHostIds.filter((x) => x !== id);
    saveMeta({ includedHostIds: hosts.map((h) => h.id).filter((h) => next.includes(h)) });
  };
  /** An empty detail says what to add and is invalid, so To do's check can find it. */
  const missing = (value: string) => (value.trim() === "" ? true : undefined);

  return (
    <div className="report-details" style={COVER_STYLE}>
      {/* The cover's lengths are the PDF's millimetres and points (off the spacing scale by design), and its fields are
          the printed lines' 22px, 10 apart, so a 24px target round each still doesn't overlap the next. */}
      <article
        ref={coverRef}
        aria-label="Cover page"
        className="report-page report-cover"
        data-audit-allow="off-scale-spacing small-target"
        data-audit-reason="Design spec §5.7, Details: the cover is laid out as the PDF prints it (22mm and 60mm margins); each field is its printed line, 22 tall, rows 10 apart"
      >
        <CoverInput
          className="report-cover__title"
          aria-label="Report title"
          placeholder="Exam Report"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            saveText("title", title);
            if (title.trim() === "") setTitle(report.title);
          }}
        />
        <div className="report-cover__rule" />
        <div className="report-cover__details">
          <span className="report-cover__label">Candidate</span>
          <CoverInput
            aria-label="Your name"
            placeholder="Add your name"
            aria-invalid={missing(name)}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => saveText("candidateName", name)}
          />
          <span className="report-cover__label">OSID</span>
          <CoverInput
            className="report-cover__field--mono"
            aria-label="OSID"
            placeholder="Add your OSID"
            aria-invalid={missing(osid) ?? (osidWrong || undefined)}
            aria-describedby={osidWrong ? "report-cover-osid-error" : undefined}
            value={osid}
            onChange={(e) => setOsid(e.target.value)}
            onBlur={() => saveText("osid", osid)}
          />
          {osidWrong && (
            <p id="report-cover-osid-error" className="report-cover__error">
              OSIDs look like OS-12345
            </p>
          )}
          <span className="report-cover__label">Email</span>
          <CoverInput
            type="email"
            aria-label="Email"
            placeholder="Add your email"
            aria-invalid={missing(email)}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => saveText("email", email)}
          />
          <span className="report-cover__label">Date</span>
          <CoverInput
            aria-label="Report date"
            value={reportDate}
            onChange={(e) => {
              dateEdited.current = true;
              setReportDate(e.target.value);
            }}
            onBlur={saveDate}
          />
        </div>
      </article>
      {lab && (
        <section aria-label="Not printed" className="report-details__extra">
          <h2 className={labelClass}>Not on the cover</h2>
          <div className="report-details__fields">
            <Field label="Exam ended at" hint="The report is due 24 hours later.">
              <Input
                type="datetime-local"
                value={examEnd}
                onChange={(e) => setExamEnd(e.target.value)}
                onBlur={() => {
                  const at = fromDateTimeInput(examEnd) ?? undefined;
                  if (at !== meta.examEndAt) saveMeta({ examEndAt: at });
                }}
              />
            </Field>
          </div>
          <fieldset ref={hostsRef} className="report-details__hosts">
            <legend className={labelClass}>Hosts in this report</legend>
            {hosts.length === 0 ? (
              <p className="report-details__empty">No hosts in this engagement yet.</p>
            ) : (
              <ul className="report-details__host-list">
                {hosts.map((h) => (
                  <li key={h.id}>
                    <label className="report-details__host">
                      <input
                        type="checkbox"
                        checked={includedHostIds.includes(h.id)}
                        onChange={(e) => toggleHost(h.id, e.target.checked)}
                        className="report-details__check"
                      />
                      <span className="report-details__host-name">{h.name}</span>
                      <span className="report-details__host-ip">{h.ip}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        </section>
      )}
    </div>
  );
}
