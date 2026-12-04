import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { PASTE_CONTEXTS } from "../../../engines/payloads/context";
import { filterChoices } from "../../../engines/payloads/filters";
import type { GeneratorId } from "../../../engines/payloads/types";
import { isDialogOpen, isTypingTarget, useKeydown } from "../../../lib/keys";
import { shortHostName } from "../../../lib/hostName";
import { WORKSPACE_SHELL } from "../../../lib/shell";
import { cx } from "../../../lib/cx";
import { Input, labelClass, Toggle, useFadeOnChange } from "../../../ui/index";
import type { ChipPickerHandle } from "../../arsenal/ChipPicker/ChipPicker";
import { HostChip } from "../../arsenal/HostChip/HostChip";
import { useFillScope } from "../../arsenal/useFillScope";
import { GeneratorTabs } from "../GeneratorTabs/GeneratorTabs";
import { PayloadParts } from "../PayloadParts/PayloadParts";
import { PayloadBlock, PayloadView } from "../PayloadView/PayloadView";
import { ReadGroup, ReadItem } from "../ReadItem/ReadItem";
import { SqlEngineRead, SqlInjectionRead, SqlPanel } from "../SqlPanel/SqlPanel";
import { TransferPanel } from "../TransferPanel/TransferPanel";
import { ToolsPicker } from "../ToolsPicker/ToolsPicker";
import { FILTER_LABEL, hasToggles, OS_LABEL, showsFilter } from "../usePayloadFit";
import { GENERATORS, inGeneratorList, isGenerator, lhostPlaceholder, otherDrawerOpen, usePayloadSession } from "../usePayloadSession/usePayloadSession";
import { usePayloadsStore, type PayloadOverride } from "../usePayloadsStore";
import "./PayloadsWorkbench.scss";

/**
 * What Raven's read shows for each generator, under the Target (design spec §5.5, Left column by generator). SQL
 * injection's Engine and Transfer's own settings come from their panels.
 */
const READS: Record<GeneratorId, { os?: boolean; context?: boolean; listen?: boolean; toggles?: boolean }> = {
  shell: { os: true, context: true, listen: true, toggles: true },
  msfvenom: { os: true, listen: true, toggles: true },
  sql: { listen: true },
  transfer: { os: true },
  encode: {},
  upgrade: { os: true },
};
/** The generators that name the payload in focus under "What each part does" (the Shell artboard draws no name). */
const NAMES_PART = new Set<GeneratorId>(["msfvenom", "sql"]);

/** ⌥O / ⌥W in the Workbench: focus the picked choice of a toggle group (or its first), ready for ⇥ and Space. */
const choiceGroup = (handle: RefObject<ChipPickerHandle | null>) => (el: HTMLDivElement | null) => {
  const focus = () => el && (el.querySelector<HTMLElement>('[aria-pressed="true"]') ?? el.querySelector<HTMLElement>("button"))?.focus();
  handle.current = el ? { open: focus, focus } : null;
};

function WorkbenchBody({ engagementId, hostId: scopeHostId }: { engagementId: string; hostId: string | null }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const s = usePayloadSession({ engagementId, hostId: scopeHostId, bodyRef, lhostField: false });
  const { generator, fit, ranked, index, setIndex, built, def, guard, note, hostRef, osRef, contextRef, callbacksRef, filterRef, toolsRef, psRef, fieldEls } = s;
  useFadeOnChange(bodyRef, generator);
  // Where SQL injection puts the parts of its step in focus, and Transfer its File, Folder, LHOST and Port.
  const [partsEl, setPartsEl] = useState<HTMLElement | null>(null);
  const [transferEl, setTransferEl] = useState<HTMLElement | null>(null);
  const override = (patch: PayloadOverride) => usePayloadsStore.getState().override(fit.hostKey, patch);
  const contexts = PASTE_CONTEXTS.filter((c) => !fit.os || c.os === "any" || c.os === fit.os);
  const blocked = fit.toggles.callbacksBlocked;
  /** A callback clue shows only while callbacks read allowed; Raven never flips the toggle. */
  const clue = blocked ? null : fit.callbackClue;
  const reads = READS[generator];
  /** Callbacks, Filter and Tools apply to Shell and msfvenom only. */
  const toggles = hasToggles(generator);
  /**
   * Transfer has no parts, so no right column: the middle takes the width. The engagement shell (gone at RAV-90) keeps
   * develop's parts under the steps: it has no Send to terminal, so its narrower middle would break long tokens.
   */
  const partsColumn = WORKSPACE_SHELL && generator !== "transfer";
  const register = (t: string) => (el: HTMLInputElement | null) => {
    if (el) fieldEls.current.set(t, el);
    else fieldEls.current.delete(t);
  };
  const lhostInput = (
    <Input
      mono aria-label="LHOST" ref={register("LHOST")} value={fit.lhostInput} placeholder={lhostPlaceholder(fit.settingsLhost)}
      onChange={(e) => usePayloadsStore.getState().setLhost(e.target.value)}
    />
  );

  /** ↵ or ↓ on the tabs goes into the generator: its first field (Transfer, Encode) or the payload body. */
  const enterOutput = () => {
    const field = generator === "transfer" ? transferEl?.querySelector<HTMLElement>("input")
      : generator === "encode" ? bodyRef.current?.querySelector<HTMLElement>("input") : null;
    (field ?? bodyRef.current)?.focus();
  };
  // SQL injection and Transfer name their own regions; the rest are the payload in view.
  const label = generator === "sql" || generator === "transfer" ? undefined : generator === "shell" ? "Payload" : GENERATORS.find((g) => g.id === generator)!.label;

  return (
    <main
      aria-label="Payloads" onKeyDown={s.onKeyDown}
      className={cx("raven-page payloads-workbench", !partsColumn && "payloads-workbench--two")}
    >
      <aside role="complementary" aria-label="Raven's read" className="payloads-workbench__read">
        <h2 className={labelClass}>Raven's read</h2>
        {WORKSPACE_SHELL ? (
          // The workspace shell sets the host with Target in the title bar; nothing here picks another.
          <ReadItem label="Target" why={fit.host ? "Set by Target in the title bar" : null} unknown="No target: set one in the title bar">
            {fit.host && (
              <span className="payloads-workbench__target">
                <span title={fit.host.name} className="payloads-workbench__target-host">{shortHostName(fit.host.name)}</span>
                {fit.host.ip && <span className="payloads-workbench__target-ip">{fit.host.ip}</span>}
              </span>
            )}
          </ReadItem>
        ) : (
          <ReadItem label="Target">
            {engagementId ? (
              // The chip's column never shrinks below 10rem, so a short name (or "No host") still reads as a control.
              <div data-host-chip-cell="" className="payloads-workbench__host-cell">
                <HostChip ref={hostRef} hosts={fit.d.hosts} loadError={fit.d.hostsError} value={fit.host?.id ?? null} onChange={s.setHostId} align="start" className="payloads-workbench__host" />
              </div>
            ) : (
              <span className="payloads-workbench__no-engagement">No active engagement</span>
            )}
          </ReadItem>
        )}
        {reads.os && (
          <ReadItem label="OS" why={fit.evidence.os} unknown="Not known: pick one">
            <div ref={choiceGroup(osRef)} className="payloads-workbench__choices">
              {(["linux", "windows"] as const).map((o) => (
                <Toggle key={o} on={fit.os === o} onChange={() => override({ os: o })} className="payloads-workbench__choice">{OS_LABEL[o]}</Toggle>
              ))}
            </div>
          </ReadItem>
        )}
        {generator === "sql" && <SqlEngineRead fit={fit} />}
        {reads.context && (
          <ReadItem label="Where you paste it" why={fit.evidence.context} unknown="Not known: pick one">
            <div ref={choiceGroup(contextRef)} className="payloads-workbench__choices">
              {contexts.map((c) => (
                // A long label truncates in its half of the column: the title keeps it whole.
                <Toggle key={c.id} on={fit.context === c.id} onChange={() => override({ context: c.id })} title={c.label} className="payloads-workbench__choice payloads-workbench__choice--long">
                  <span className="payloads-workbench__choice-text">{c.label}</span>
                </Toggle>
              ))}
            </div>
          </ReadItem>
        )}
        {reads.listen && (
          <div className="payloads-workbench__listen">
            <label className="read-item">
              <span className="read-item__label">LHOST</span>
              {lhostInput}
            </label>
            <label className="read-item">
              <span className="read-item__label">LPORT</span>
              <Input
                mono aria-label="LPORT" ref={register("LPORT")} value={fit.portInput} placeholder={fit.settingsPort ? `Settings: ${fit.settingsPort}` : "443"} inputMode="numeric"
                onChange={(e) => override({ port: e.target.value.replace(/\D/g, "") })}
              />
            </label>
          </div>
        )}
        {toggles && (
          <ReadItem label="Callbacks" why={blocked ? "set by you: binds first" : null}>
            <div ref={choiceGroup(callbacksRef)} className="payloads-workbench__choices">
              <Toggle on={!blocked} onChange={() => override({ callbacksBlocked: false })} className="payloads-workbench__choice">
                <span className={clue ? "payloads-workbench__clue" : undefined}>Allowed</span>
              </Toggle>
              <Toggle on={blocked} onChange={() => override({ callbacksBlocked: true })} className="payloads-workbench__choice">Blocked</Toggle>
            </div>
            {clue && <span className="payloads-workbench__clue-line">{clue}</span>}
          </ReadItem>
        )}
        {showsFilter(generator, fit.filterApplies) && (
          <ReadItem label="Filter">
            <div ref={choiceGroup(filterRef)} className="payloads-workbench__choices">
              {filterChoices(fit.os).map((f) => (
                <Toggle key={f} on={fit.filter === f} onChange={() => override({ filter: f })} title={f === "off" ? "Off" : FILTER_LABEL[f]} className="payloads-workbench__choice payloads-workbench__choice--long">
                  <span className="payloads-workbench__choice-text">{f === "off" ? "Off" : FILTER_LABEL[f]}</span>
                </Toggle>
              ))}
            </div>
          </ReadItem>
        )}
        {toggles && (
          <ReadItem label="Tools">
            <div className="payloads-workbench__tools">
              <ToolsPicker ref={toolsRef} own={fit.toggles.tools} log={fit.logTools} onChange={(tools) => override({ tools })} />
            </div>
          </ReadItem>
        )}
        {generator === "sql" && (
          <>
            <ReadGroup title="Injection" />
            <SqlInjectionRead fit={fit} />
          </>
        )}
        {generator === "transfer" && (
          <>
            <ReadGroup title="Transfer" />
            <div ref={setTransferEl} className="payloads-workbench__slot" />
          </>
        )}
      </aside>

      <div className="payloads-workbench__column">
        <GeneratorTabs generator={generator} onEnter={enterOutput} />
        <section ref={bodyRef} tabIndex={-1} aria-label={label} className="payloads-workbench__output">
          {ranked && (
            <PayloadView
              fits={ranked.fits} misfits={ranked.misfits} marks={ranked.marks} index={index} onIndex={setIndex} ordered={ranked.ordered}
              built={built} fitsLine={s.fitsLine ? `Fits: ${s.fitsLine}` : null} numbered parts={!partsColumn} {...s.blockProps}
            />
          )}
          {generator === "encode" && (
            <div className="payloads-workbench__encode">
              <label className="read-item">
                <span className="read-item__label">PowerShell command to encode</span>
                <Input mono ref={psRef} aria-label="PowerShell command" value={s.psCommand} onChange={(e) => s.setPsCommand(e.target.value)} />
              </label>
              {built && (
                <PayloadBlock
                  built={built} pasteLabel="Paste into cmd.exe or PowerShell" numbered parts={!partsColumn} note={note} noteWarn={guard.hint !== null}
                  onCopy={() => s.copy(false)} onCopyListener={s.copyListener} onSend={s.blockProps.onSend}
                />
              )}
            </div>
          )}
          {generator === "transfer" && (
            <TransferPanel
              engagementId={engagementId} hostId={s.hostId} fit={fit} focusToken={s.focusToken} autoFocus={!inGeneratorList()}
              fieldsIn={transferEl} lhostInput={lhostInput}
            />
          )}
          {generator === "sql" && <SqlPanel fit={fit} onFocusToken={s.focusToken} settings={false} {...(partsColumn ? { partsIn: partsEl } : {})} />}
          {s.status && <p role="alert" className="payloads-workbench__status">{s.status}</p>}
        </section>
      </div>

      {partsColumn && (
        <aside ref={setPartsEl} aria-label="What each part does" className="payloads-workbench__parts">
          {generator !== "sql" && <PayloadParts parts={built?.parts ?? []} name={NAMES_PART.has(generator) ? def?.title : null} />}
        </aside>
      )}
    </main>
  );
}

/**
 * `/payloads` (the Payloads tab in the workspace shell), design spec §5.5: three columns. Raven's read on the left (the
 * Target, then only what the generator in front of you reads, then its own settings), the generator tabs over the fits
 * and steps in the middle, and what each part of the payload in focus does on the right (Transfer has none, so two
 * columns). Same fit, overrides and keys as the drawer. `?generator=transfer` opens on that generator. Esc goes back
 * where you came from.
 */
export function PayloadsWorkbench() {
  const { engagementId, hostId, pending } = useFillScope();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const asked = params.get("generator");
  useEffect(() => {
    if (isGenerator(asked)) usePayloadsStore.getState().setGenerator(asked);
  }, [asked]);

  useKeydown((e) => {
    // An Arsenal or Notes drawer over the Workbench takes Esc first.
    if (e.key !== "Escape" || e.defaultPrevented || isDialogOpen() || otherDrawerOpen()) return;
    if (isTypingTarget(e.target) && !inGeneratorList()) {
      (e.target as HTMLElement).blur();
      return;
    }
    e.preventDefault();
    // The first entry of the session has nowhere to go back to.
    void (location.key === "default" ? navigate("/") : navigate(-1));
  });

  // Until the remembered engagement is confirmed there is nothing to read; then one mount per engagement.
  if (pending) return null;
  return <WorkbenchBody key={engagementId} engagementId={engagementId} hostId={hostId} />;
}
