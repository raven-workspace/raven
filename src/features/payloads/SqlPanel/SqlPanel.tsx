import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { buildSql, SQL_ENGINES, SQL_EXEC, SQL_STEPS, SQL_URL_NOTE, sqlExecIds, type SqlEngine, type SqlPoint, type SqlValues } from "../../../engines/payloads/sql";
import type { BuiltPayload } from "../../../engines/payloads/types";
import { copyPlain } from "../../../lib/clipboard";
import { reportError } from "../../../lib/lockSignal";
import { cx } from "../../../lib/cx";
import { ChipSet, CommandBlock, DisclosureCaret, Input, labelClass, Toggle } from "../../../ui/index";
import { PayloadCommand } from "../PayloadCommand/PayloadCommand";
import { PayloadParts } from "../PayloadParts/PayloadParts";
import { sendProps } from "../PayloadView/PayloadView";
import { ReadItem } from "../ReadItem/ReadItem";
import type { PayloadFit } from "../usePayloadFit";
import { lhostPlaceholder } from "../usePayloadSession/usePayloadSession";
import { usePayloadsStore, type PayloadOverride } from "../usePayloadsStore";
import { RavenError } from "../../../types/errors";
import { useSendToTerminal } from "../../terminal/sendToTerminal";
import "./SqlPanel.scss";

const ENGINE_LABEL: Record<SqlEngine, string> = { mssql: "MSSQL", mysql: "MySQL", postgres: "PostgreSQL", oracle: "Oracle", sqlite: "SQLite" };
const POINTS: { id: SqlPoint; label: string }[] = [
  { id: "url-param", label: "URL parameter" },
  { id: "form-field", label: "Form field" },
  { id: "client-session", label: "Client session" },
];
const SHELLS = [
  { id: "ps-b64", label: "PowerShell base64" },
  { id: "nishang-cradle", label: "Nishang cradle" },
  { id: "nc-exe", label: "nc.exe" },
];
type CarryKey = "columns" | "reflected" | "table" | "column";
/** The value each step finds, typed once in that step and carried into every later one. */
const STEP_INPUT: Partial<Record<(typeof SQL_STEPS)[number]["id"], { key: CarryKey; label: string; placeholder: string; numeric?: boolean }>> = {
  "column-count": { key: "columns", label: "Columns", placeholder: "count that worked", numeric: true },
  "reflected-columns": { key: "reflected", label: "Shown column", placeholder: "1", numeric: true },
  tables: { key: "table", label: "Table", placeholder: "users" },
  columns: { key: "column", label: "Column", placeholder: "username,password" },
};
/** The input each unfilled token lives in, when it lives in this panel (LHOST only with `lhostField`). */
const TOKEN_INPUT: Record<string, string> = { COLUMNS: "columns", TABLE: "table", COLUMN: "column", PATH: "path", LHOST: "lhost" };
/** Exec payloads that embed a reverse shell, so need LHOST. */
const CALLS_BACK = new Set(["mssql-xp_cmdshell", "postgres-copy-program"]);
/** Armed for one exact block, for one action: any change to it (engine, point, values) needs a fresh confirm. */
const armKey = (action: "copy" | "send", id: string, text: string) => `${action}|${id}|${text}`;

/** buildSql, with its refusals (a step that has no client-session form, a bad name) as a line to show, not a crash. */
function tryBuild(id: string, title: string, engine: SqlEngine, point: SqlPoint, values: SqlValues): { built: BuiltPayload } | { error: string } {
  try {
    return { built: buildSql(id, engine, point, values) };
  } catch (e) {
    return { error: (RavenError.from(e).message).replace(id, title) };
  }
}

/**
 * One step or exec payload: its text with Copy and Send, the listener if it calls back, what each part does, notes. The
 * URL-encoding note shows once above step 1 (design spec §5.5), so it is not repeated here.
 */
function SqlPayload({ title, result, note, onCopy, onSend, parts = true }: {
  title: string; result: ReturnType<typeof tryBuild>;
  /** The guard's note for this payload's blocks (why it held a Copy or Send back), if it holds one. */
  note: (b: BuiltPayload) => string | null;
  /** Fold what each part does in under it (the drawer); the Workbench shows the parts in its own column. */
  parts?: boolean;
  /** "guarded" when the guard held the copy back. */
  onCopy: (b: BuiltPayload) => "copied" | "guarded";
  /** Send to terminal for a block of the payload, through the same guard; none, no Send. */
  onSend?: ((b: BuiltPayload, block: SqlBlock) => void) | undefined;
}) {
  if ("error" in result) return <p className="sql-payload__muted">Skip here: {result.error}.</p>;
  const b = result.built;
  const held = note(b);
  const send = (block: SqlBlock, what: string) => sendProps(onSend && (() => onSend(b, block)), what);
  return (
    <div className="sql-payload">
      {b.prepare && <CommandBlock text={b.prepare} name={`${title} prepare on Kali`} copyLabel={`Copy ${title} prepare on Kali`} placeholders {...send("prepare", `${title} prepare on Kali`)} />}
      {b.listener && <CommandBlock text={b.listener} name={`${title} listener`} copyLabel={`Copy ${title} listener`} placeholders {...send("listener", `${title} listener`)} />}
      <PayloadCommand text={b.text} name={`${title} payload`} copyLabel={`Copy ${title}`} onCopyAction={() => Promise.resolve(onCopy(b))} placeholders {...send("payload", title)} />
      {held && <p role="status" className="sql-payload__armed">{held}</p>}
      {parts && <PayloadParts parts={b.parts} layout="folded" />}
      {b.notes.filter((n) => n !== SQL_URL_NOTE).map((n) => <p key={n} className="sql-payload__muted">{n}</p>)}
    </div>
  );
}

/** A payload's command blocks, each guarded (and sent) on its own. */
type SqlBlock = "prepare" | "listener" | "payload";
const blockText = (b: BuiltPayload, block: SqlBlock) => (block === "payload" ? b.text : (b[block] ?? ""));
/** The unfilled tokens showing in one block (the payload's own list covers all three). */
const blockTokens = (b: BuiltPayload, block: SqlBlock) => b.unresolved.filter((u) => blockText(b, block).includes(`{${u}}`));

/**
 * A step's or run command's heading. Once it is finished it is a button: folded, one line with the result (the value
 * found, or "copied"); reopened, the title with an open caret. Unfinished, plain text: nothing you haven't done hides.
 */
function FoldHeading({ label, level, finished, folded, result, mono, onToggle }: {
  label: string; level: "h3" | "h4"; finished: boolean; folded: boolean; result: string; mono: boolean; onToggle: () => void;
}) {
  const H = level;
  // A run command's title is a size down from a step's (14/20 600).
  if (!finished) return <H className={cx("fold-heading", level === "h4" && "fold-heading--minor")}>{label}</H>;
  return (
    <H>
      <button
        type="button" aria-expanded={!folded} aria-label={folded ? `${label}: ${result}` : label} onClick={onToggle}
        className="fold-heading__toggle"
      >
        <DisclosureCaret open={!folded} className="fold-heading__caret" />
        <span className={`fold-heading__label fold-heading__label--${folded ? "folded" : "open"}`}>{label}</span>
        {folded && <span className={`fold-heading__result fold-heading__result--${mono ? "mono" : "text"}`}>{result}</span>}
      </button>
    </H>
  );
}

/** The SQL settings stick per host, in the Payloads store. */
function useSqlSettings(fit: PayloadFit) {
  const ov = usePayloadsStore((s) => s.overrides[fit.hostKey]);
  const set = (patch: PayloadOverride) => usePayloadsStore.getState().override(fit.hostKey, patch);
  const engine: SqlEngine = fit.dbEngine ?? "mysql";
  const point: SqlPoint = ov?.sqlPoint ?? "url-param";
  const values: SqlValues = ov?.sqlValues ?? {};
  return { ov, set, engine, point, values, setValues: (patch: SqlValues) => set({ sqlValues: { ...values, ...patch } }) };
}

const ENGINE_UNKNOWN = "Not known from the host's ports: showing MySQL; pick one";
const BREAK_HINT = "' for a string; empty for a number";

/** The Workbench's Engine, in Raven's read (design spec §5.5): the five toggles wrap by their width. */
export function SqlEngineRead({ fit }: { fit: PayloadFit }) {
  const { set, engine } = useSqlSettings(fit);
  return (
    <ReadItem label="Engine" why={fit.evidence.dbEngine} unknown={ENGINE_UNKNOWN}>
      <ChipSet className="sql-panel__engines">
        {SQL_ENGINES.map((e) => (
          <Toggle key={e} on={e === engine} onChange={() => set({ sqlEngine: e })} className="sql-panel__engine">{ENGINE_LABEL[e]}</Toggle>
        ))}
      </ChipSet>
    </ReadItem>
  );
}

/** The Workbench's Injection settings under Raven's read: Inject into as two-up toggles, then Break (6rem). */
export function SqlInjectionRead({ fit }: { fit: PayloadFit }) {
  const { set, point, values, setValues } = useSqlSettings(fit);
  return (
    <>
      <ReadItem label="Inject into">
        <div className="sql-panel__points">
          {POINTS.map((p) => (
            <Toggle key={p.id} on={p.id === point} onChange={() => set({ sqlPoint: p.id })} title={p.label} className="sql-panel__point">
              <span className="sql-panel__point-text">{p.label}</span>
            </Toggle>
          ))}
        </div>
      </ReadItem>
      {point !== "client-session" && (
        <ReadItem label="Break" why={BREAK_HINT}>
          <Input mono aria-label="Break" value={values.prefix ?? "'"} onChange={(e) => setValues({ prefix: e.target.value })} className="sql-panel__break-input" />
        </ReadItem>
      )}
    </>
  );
}

/**
 * SQL injection (drawer and Workbench): the engine (inferred from the host's database port, overridable), where you
 * inject, then the ten steps in order. Each step builds from what earlier steps found (column count, shown column,
 * table, column), typed once in the step that finds it. The engine's exec payloads follow. Choices stick per host.
 * A finished step (its value filled, or copied when it has no value) folds to one line; ↵ or a click reopens it.
 */
export function SqlPanel({ fit, onFocusToken, lhostField, settings = true, partsIn }: {
  fit: PayloadFit;
  /** Engine, Inject into and Break at the top (the drawer); the Workbench has them in Raven's read. */
  settings?: boolean;
  /**
   * The Workbench's parts column: what each part of the step or run command in focus does goes there (the first
   * unfinished step until focus moves into another). Undefined folds the parts in under each step, as the drawer does.
   */
  partsIn?: HTMLElement | null;
  /** Focus the field for a token this panel has no input for (LHOST, LPORT): the view's own. */
  onFocusToken?: (token: string) => void;
  /** Show an LHOST field above the run commands that call back (the drawer; the Workbench has one on the left). */
  lhostField?: boolean;
}) {
  const { ov, set, engine, point, values, setValues } = useSqlSettings(fit);
  const columned = partsIn !== undefined;
  const [armed, setArmed] = useState<{ arm: string; hint: string } | null>(null);
  const [status, setStatus] = useState<string>();

  const inputs = useRef(new Map<string, HTMLInputElement>());
  const setInput = (key: string, el: HTMLInputElement | null) => {
    if (el) inputs.current.set(key, el);
    else inputs.current.delete(key);
  };
  const terminal = useSendToTerminal();
  /**
   * The one guard for Copy and Send (as the Arsenal's copy guard): an unfilled token in the block jumps to its field and
   * holds the press back once; then, for a Send, a multi-line block for a shell that may run each line as it arrives
   * holds it back once more (RAV-157). The held press's note names its action. True when it held the press back.
   */
  const holds = (action: "copy" | "send", id: string, b: BuiltPayload, block: SqlBlock): boolean => {
    const text = blockText(b, block);
    const arm = armKey(action, id, text);
    const again = action === "copy" ? "Copy again to copy anyway" : "Send again to send anyway";
    const tokens = blockTokens(b, block);
    const passedTokens = armed !== null && (armed.arm === arm || armed.arm === `${arm}|lines`);
    if (tokens.length > 0 && !passedTokens) {
      setArmed({ arm, hint: `${tokens.map((u) => `{${u}}`).join(" ")} not filled. ${again}` });
      const t = tokens[0]!;
      const el = TOKEN_INPUT[t] ? inputs.current.get(TOKEN_INPUT[t]) : undefined;
      if (el) el.focus();
      else onFocusToken?.(t);
      return true;
    }
    const lines = action === "send" ? terminal?.hold(text) : null;
    if (lines && armed?.arm !== `${arm}|lines`) {
      setArmed({ arm: `${arm}|lines`, hint: `${lines.lines} lines, and this shell ${lines.known ? "would" : "may"} run each as it arrives. ${again}` });
      return true;
    }
    setArmed(null);
    return false;
  };
  /** The guard's note under a payload, while it holds one of that payload's blocks. */
  const noteFor = (id: string) => (b: BuiltPayload) =>
    armed && (["prepare", "listener", "payload"] as const).some((k) => [armKey("copy", id, blockText(b, k)), armKey("send", id, blockText(b, k))].some((a) => armed.arm === a || armed.arm === `${a}|lines`)) ? armed.hint : null;
  /** Copies a payload through the guard; "guarded" when it held the copy back. */
  const copy = (id: string, b: BuiltPayload): "copied" | "guarded" => {
    if (holds("copy", id, b, "payload")) return "guarded";
    setStatus(undefined);
    copyPlain(b.text).then(() => setStatus(`Copied: ${b.def.title}`), (e: unknown) => {
      reportError(e);
      setStatus(RavenError.from(e).message);
    });
    return "copied";
  };
  /** Send to terminal (design spec §5.5) for one block, through the guard. A sent payload counts as copied: it folds. */
  const send = (id: string, key: CarryKey | undefined, b: BuiltPayload, block: SqlBlock) => {
    if (!terminal || holds("send", id, b, block)) return;
    terminal.type(blockText(b, block));
    if (block === "payload") done(id, key);
  };

  const carry = (key: CarryKey, numeric: boolean | undefined, raw: string) => {
    if (!numeric) return setValues({ [key]: raw });
    const digits = raw.replace(/\D/g, "");
    setValues({ [key]: digits ? Number(digits) : undefined });
  };
  const execValues: SqlValues = { ...values, table: undefined, LHOST: fit.lhost, LPORT: fit.port };
  const execIds = sqlExecIds(engine);

  // Folding. Finished: a step with a value field once it is filled, anything else once copied (this session, per host).
  // A copy counts for the engine and injection point it was built for: another one is other text, not yet copied.
  // `held` keeps a finished step open: reopened, or its field being typed in. Copying it, or leaving it for another
  // field or button, lets it fold again. It belongs to one host: another host starts with nothing held.
  const copied = new Set(ov?.sqlCopied ?? []);
  const copiedKey = (id: string) => `${engine}:${point}:${id}`;
  const [heldState, setHeld] = useState<{ host: string; ids: ReadonlySet<string> }>(() => ({ host: fit.hostKey, ids: new Set() }));
  // Another host drops the holds outright, so coming back (A → B → A) does not revive the old ones.
  if (heldState.host !== fit.hostKey) setHeld({ host: fit.hostKey, ids: new Set() });
  const held = heldState.host === fit.hostKey ? heldState.ids : new Set<string>();
  const hold = (id: string, on: boolean) => setHeld((h) => {
    const ids = h.host === fit.hostKey ? h.ids : new Set<string>();
    if (ids.has(id) === on) return h.host === fit.hostKey ? h : { host: fit.hostKey, ids };
    const n = new Set(ids);
    if (on) n.add(id);
    else n.delete(id);
    return { host: fit.hostKey, ids: n };
  });
  const filled = (key: CarryKey | undefined) => key !== undefined && values[key] !== undefined && values[key] !== "";
  const finished = (id: string, key?: CarryKey) => (key ? filled(key) : copied.has(copiedKey(id)));
  const isFolded = (id: string, key?: CarryKey) => finished(id, key) && !held.has(id);
  /** Steps then run commands, in order: where focus goes once one folds. */
  const order: { id: string; title: string; key?: CarryKey }[] = [
    ...SQL_STEPS.map((s) => ({ id: s.id as string, title: s.title as string, key: STEP_INPUT[s.id]?.key })),
    ...execIds.map((id) => ({ id, title: SQL_EXEC.find((e) => e.id === id)!.title as string })),
  ];
  // The item whose parts the Workbench's column explains: the one focus last went into, else the first unfinished step.
  const [focusId, setFocusId] = useState<string | null>(null);
  const inFocus = order.find((o) => o.id === focusId) ?? order.find((o) => !finished(o.id, o.key)) ?? order[0]!;
  const focusStep = SQL_STEPS.findIndex((s) => s.id === inFocus.id);
  const focusBuilt = columned ? tryBuild(inFocus.id, inFocus.title, engine, point, focusStep >= 0 ? values : execValues) : null;
  const rootRef = useRef<HTMLElement>(null);
  // Focus to move after a render: into one item (its field, else its Copy), or to the next open item after one.
  const focusTo = useRef<{ id: string; after: boolean } | null>(null);
  const [, setFocusTick] = useState(0);
  const setFocusTo = (to: { id: string; after: boolean }) => {
    focusTo.current = to;
    setFocusTick((n) => n + 1);
  };
  useEffect(() => {
    const to = focusTo.current;
    if (!to) return;
    focusTo.current = null;
    // An item's field (↵ there copies it), else its Copy.
    const target = (o: (typeof order)[number]) => {
      const li = rootRef.current?.querySelector<HTMLElement>(`[data-sql-item="${o.id}"]`);
      return li?.querySelector<HTMLElement>("input") ?? li?.querySelector<HTMLElement>(`button[aria-label="Copy ${o.title}"]`) ?? null;
    };
    const at = order.findIndex((o) => o.id === to.id);
    if (!to.after) return void target(order[at]!)?.focus();
    // The next open item with something to act on; an earlier one when nothing follows.
    const rest = [...order.slice(at + 1), ...order.slice(0, at)];
    for (const o of rest) {
      const el = isFolded(o.id, o.key) ? null : target(o);
      if (el) return void el.focus();
    }
  });
  /** Copies a step or run command; a finished one folds and focus moves on; a step still waiting for its value goes to its field. */
  const copyItem = (id: string, key: CarryKey | undefined, b: BuiltPayload) => {
    const r = copy(id, b);
    if (r === "copied") done(id, key);
    return r;
  };
  /** A step or run command copied or sent: it counts as copied, folds once finished, and focus moves on. */
  function done(id: string, key: CarryKey | undefined) {
    if (!copied.has(copiedKey(id))) set({ sqlCopied: [...copied, copiedKey(id)] });
    hold(id, false);
    setFocusTo({ id, after: !key || filled(key) });
  }
  const toggle = (id: string, key: CarryKey | undefined) => {
    if (!isFolded(id, key)) return hold(id, false);
    hold(id, true);
    // A reopened step with a value is reopened to change it: its field.
    if (key) setFocusTo({ id, after: false });
  };
  /**
   * Leaving an item for a field or button elsewhere lets it fold (focus lost to nowhere, or to another app, does not).
   * By keyboard it folds at once; by mouse only once the click is done, so the content does not shift under it.
   */
  const pointerDown = useRef(false);
  const pendingFolds = useRef(new Set<string>());
  const holdRef = useRef(hold);
  useEffect(() => {
    holdRef.current = hold;
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const down = () => {
      pointerDown.current = true;
    };
    // After pointerup the click is dispatched in the same task: fold on the next one. A cancelled press (pointercancel)
    // or the window losing focus mid-press ends the press the same way, so keyboard folds never wait for a next click.
    const up = () => {
      pointerDown.current = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const id of pendingFolds.current) holdRef.current(id, false);
        pendingFolds.current.clear();
      });
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
      clearTimeout(timer);
    };
  }, []);
  const onLeave = (id: string) => (e: FocusEvent<HTMLLIElement>) => {
    if (!(e.relatedTarget instanceof Node) || e.currentTarget.contains(e.relatedTarget)) return;
    if (pointerDown.current) pendingFolds.current.add(id);
    else hold(id, false);
  };

  return (
    <section ref={rootRef} aria-label="SQL injection" className="sql-panel">
      {settings && <div className="sql-panel__settings">
        <span className={labelClass}>Engine</span>
        <div className="sql-panel__choices sql-panel__choices--5">
          {SQL_ENGINES.map((e) => (
            <Toggle key={e} on={e === engine} onChange={() => set({ sqlEngine: e })}>{ENGINE_LABEL[e]}</Toggle>
          ))}
        </div>
        <span />
        {fit.evidence.dbEngine ? (
          <span className="sql-panel__hint">{fit.evidence.dbEngine}</span>
        ) : (
          <span className="sql-panel__unknown">{ENGINE_UNKNOWN}</span>
        )}
        <span className={labelClass}>Inject into</span>
        <div className="sql-panel__choices sql-panel__choices--3">
          {POINTS.map((p) => (
            <Toggle key={p.id} on={p.id === point} onChange={() => set({ sqlPoint: p.id })}>{p.label}</Toggle>
          ))}
        </div>
        {point !== "client-session" && (
          <>
            <span className={labelClass}>Break</span>
            <label className="sql-panel__break">
              <Input mono aria-label="Break" value={values.prefix ?? "'"} onChange={(e) => setValues({ prefix: e.target.value })} />
              <span className="sql-panel__hint">{BREAK_HINT}</span>
            </label>
          </>
        )}
      </div>}

      {point === "url-param" && <p className="sql-panel__hint">{SQL_URL_NOTE}</p>}
      <ol aria-label="SQL steps" className="sql-panel__steps">
        {SQL_STEPS.map((step, i) => {
          const input = STEP_INPUT[step.id];
          const result = tryBuild(step.id, step.title, engine, point, values);
          const key = input?.key;
          const folded = isFolded(step.id, key);
          // ↵ (or ⌘↵) in the step's own field copies the step.
          const onKey = (e: KeyboardEvent<HTMLLIElement>) => {
            if (e.key !== "Enter" || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
            if (!(e.target instanceof HTMLInputElement) || !("built" in result)) return;
            e.preventDefault();
            copyItem(step.id, key, result.built);
          };
          const heading = (
            <FoldHeading
              label={`${i + 1}. ${step.title}`} level="h3" finished={finished(step.id, key)} folded={folded}
              result={key ? String(values[key]) : "copied"} mono={!!key} onToggle={() => toggle(step.id, key)}
            />
          );
          if (folded) return <li key={step.id} data-sql-item={step.id} onFocus={() => setFocusId(step.id)} className="sql-panel__step-folded">{heading}</li>;
          return (
            <li
              key={step.id} data-sql-item={step.id} onKeyDown={onKey} onBlur={onLeave(step.id)} onFocus={() => setFocusId(step.id)}
              className={cx("sql-panel__step", step.id === inFocus.id && "sql-panel__step--current")}
            >
              {heading}
              <p className="sql-panel__hint">{step.explain}</p>
              <SqlPayload title={step.title} result={result} note={noteFor(step.id)} parts={!columned} onCopy={(b) => copyItem(step.id, key, b)} onSend={terminal ? (b, block) => send(step.id, key, b, block) : undefined} />
              {input && (
                <label className="sql-panel__found">
                  <span className="sql-panel__field-label">{input.label} found</span>
                  <Input
                    mono aria-label={input.label} placeholder={input.placeholder} ref={(el) => setInput(input.key, el)}
                    inputMode={input.numeric ? "numeric" : undefined}
                    value={values[input.key] === undefined ? "" : String(values[input.key])}
                    onChange={(e) => {
                      hold(step.id, true);
                      carry(input.key, input.numeric, e.target.value);
                    }}
                  />
                </label>
              )}
            </li>
          );
        })}
      </ol>

      <section aria-label={`Run commands (${ENGINE_LABEL[engine]})`} className="sql-panel__run">
        <h3 className={labelClass}>Run commands for {ENGINE_LABEL[engine]}</h3>
        <div className="sql-panel__run-fields">
          {lhostField && !values.cmd && execIds.some((id) => CALLS_BACK.has(id)) && (
            <label className="sql-panel__row">
              <span className="sql-panel__token">LHOST</span>
              <Input
                mono aria-label="LHOST" ref={(el) => setInput("lhost", el)} value={fit.lhostInput} placeholder={lhostPlaceholder(fit.settingsLhost)}
                onChange={(e) => usePayloadsStore.getState().setLhost(e.target.value)}
              />
            </label>
          )}
          {(engine === "mysql" || engine === "mssql") && (
            <label className="sql-panel__row">
              <span className="sql-panel__field-label">File path</span>
              <Input mono aria-label="File path" ref={(el) => setInput("path", el)} value={values.path ?? ""} placeholder={engine === "mysql" ? "/var/www/html/zz.php" : "C:\\Windows\\win.ini"} onChange={(e) => setValues({ path: e.target.value })} />
            </label>
          )}
          {engine === "mssql" && (
            <div className="sql-panel__row">
              <span className="sql-panel__field-label">Shell</span>
              <div className="sql-panel__shells">
                {SHELLS.map((s) => (
                  // At 1100 the three share a narrow column: a long label truncates and keeps its title.
                  <Toggle key={s.id} on={(values.shell ?? "ps-b64") === s.id} onChange={() => setValues({ shell: s.id })} title={s.label} className="sql-panel__shell">
                    <span className="sql-panel__shell-text">{s.label}</span>
                  </Toggle>
                ))}
              </div>
            </div>
          )}
        </div>
        {execIds.length === 0 ? (
          <p className="sql-panel__hint">No OS command or file payloads for {ENGINE_LABEL[engine]} here.</p>
        ) : (
          <ul aria-label="Run commands" className="sql-panel__exec">
            {execIds.map((id) => {
              const x = SQL_EXEC.find((e) => e.id === id)!;
              const folded = isFolded(id);
              const heading = (
                <FoldHeading label={x.title} level="h4" finished={finished(id)} folded={folded} result="copied" mono={false} onToggle={() => toggle(id, undefined)} />
              );
              if (folded) return <li key={id} data-sql-item={id} onFocus={() => setFocusId(id)}>{heading}</li>;
              return (
                <li key={id} data-sql-item={id} onBlur={onLeave(id)} onFocus={() => setFocusId(id)} className="sql-panel__exec-item">
                  {heading}
                  <SqlPayload title={x.title} result={tryBuild(id, x.title, engine, point, execValues)} note={noteFor(id)} parts={!columned} onCopy={(b) => copyItem(id, undefined, b)} onSend={terminal ? (b, block) => send(id, undefined, b, block) : undefined} />
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {status && <p role="status" className="sql-panel__hint">{status}</p>}
      {partsIn && focusBuilt && createPortal(
        <PayloadParts parts={"built" in focusBuilt ? focusBuilt.built.parts : []} name={focusStep >= 0 ? `${focusStep + 1}. ${inFocus.title}` : inFocus.title} />,
        partsIn,
      )}
    </section>
  );
}
