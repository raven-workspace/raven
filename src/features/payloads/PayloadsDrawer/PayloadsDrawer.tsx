import { ArrowsOut } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useMatch, useNavigate } from "react-router";
import { isFreeKey, useKeydown } from "../../../lib/keys";
import { BELOW_TITLE_BAR, HintLine, IconButton, Input, useDrawerPresence, useFadeOnChange } from "../../../ui/index";
import { useFillScope } from "../../arsenal/useFillScope";
import { ContextChips } from "../ContextChips/ContextChips";
import { PayloadBlock, PayloadView } from "../PayloadView/PayloadView";
import { SqlPanel } from "../SqlPanel/SqlPanel";
import { TransferPanel } from "../TransferPanel/TransferPanel";
import { hasToggles, showsFilter } from "../usePayloadFit";
import { GENERATOR_LIST_ID, GENERATORS, hintsFor, usePayloadSession } from "../usePayloadSession/usePayloadSession";
import { usePayloadsStore } from "../usePayloadsStore";
import { TabMarker } from "../../../ui/TabMarker";
import "./PayloadsDrawer.scss";

const TABBABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]";
/** The drawer's Tab stops, in order. */
const tabStops = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.tabIndex >= 0 && !el.closest("[hidden], [inert]"));

/**
 * Keeps ⇥ inside the drawer: past its last control (or from the payload body with nothing after it) Tab comes round to
 * the generator tabs and Full screen; ⇧⇥ from the first comes round to the last. The page behind never takes focus.
 */
function wrapTab(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== "Tab" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const stops = tabStops(e.currentTarget);
  const at = document.activeElement;
  if (stops.length === 0 || !(at instanceof Node)) return;
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  /** `a` is `b` or comes after it. */
  const after = (a: Node, b: Node) => a === b || (b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  if (!e.shiftKey && after(at, last)) {
    e.preventDefault();
    first.focus();
  } else if (e.shiftKey && after(first, at)) {
    e.preventDefault();
    last.focus();
  }
}

function DrawerBody({ engagementId, hostId: routeHostId }: { engagementId: string; hostId: string | null }) {
  const navigate = useNavigate();
  const bodyRef = useRef<HTMLDivElement>(null);
  const s = usePayloadSession({ engagementId, hostId: routeHostId, bodyRef, onEscape: () => usePayloadsStore.getState().close() });
  const { generator, fit, ranked, index, setIndex, built, guard, note, hostRef, osRef, contextRef, callbacksRef, filterRef, toolsRef, portRef, psRef } = s;
  useFadeOnChange(bodyRef, generator);
  const hints = useMemo(
    () => hintsFor(generator, "close", [], ranked?.ordered, fit.filterApplies),
    [generator, ranked?.ordered, fit.filterApplies],
  );

  return (
    <div
      className="payloads-drawer__body"
      onKeyDown={(e) => {
        s.onKeyDown(e);
        wrapTab(e);
      }}
    >
      <header className="payloads-drawer__header">
        <div role="tablist" aria-label="Generator" className="payloads-drawer__tabs">
          <TabMarker className="payloads-drawer__marker" />
          {GENERATORS.map((g, i) => (
            <button
              key={g.id} type="button" role="tab" aria-selected={generator === g.id} title={`⌥${i + 1}`}
              onClick={() => usePayloadsStore.getState().setGenerator(g.id)}
              // An inset ring, not a border: six tabs at 13px fit the 560px drawer beside Full screen. Only the selected one
              // is outlined (accent, the list's TabMarker, which glides to it); the rest are plain until hovered, so the
              // row reads as one choice, not six boxes.
              className="payloads-drawer__tab"
            >
              {g.label}
            </button>
          ))}
        </div>
        <IconButton
          icon={ArrowsOut} label="Full screen"
          onClick={() => {
            usePayloadsStore.getState().close();
            void navigate("/payloads");
          }}
        />
      </header>
      <ContextChips fit={fit} engagementId={engagementId} onHost={s.setHostId} onDone={() => bodyRef.current?.focus()} toggleRow={hasToggles(generator)} filterChip={showsFilter(generator, fit.filterApplies)} hostRef={hostRef} osRef={osRef} contextRef={contextRef} portRef={portRef}
        callbacksRef={callbacksRef} filterRef={filterRef} toolsRef={toolsRef}
      />
      <div ref={bodyRef} tabIndex={-1} className="payloads-drawer__output">
        {ranked && (
          <PayloadView
            fits={ranked.fits} misfits={ranked.misfits} marks={ranked.marks} index={index} onIndex={setIndex} ordered={ranked.ordered}
            built={built} shared={s.shared} msfRow={s.msfRow} fitsLine={s.fitsLine ? `Fits: ${s.fitsLine}` : null} {...s.blockProps}
          />
        )}
        {generator === "encode" && (
          <div className="payloads-drawer__encode">
            <label className="payloads-drawer__field">
              <span className="payloads-drawer__field-label">PowerShell command to encode</span>
              <Input mono ref={psRef} aria-label="PowerShell command" value={s.psCommand} onChange={(e) => s.setPsCommand(e.target.value)} />
            </label>
            {built && (
              <PayloadBlock
                built={built} pasteLabel="Paste into cmd.exe or PowerShell" note={note} noteWarn={guard.hint !== null}
                onCopy={() => s.copy(false)} onCopyListener={s.copyListener}
              />
            )}
          </div>
        )}
        {generator === "transfer" && <TransferPanel engagementId={engagementId} hostId={s.hostId} fit={fit} lhostField focusToken={s.focusToken} />}
        {generator === "sql" && <SqlPanel fit={fit} onFocusToken={s.focusToken} lhostField />}
        {s.status && <p role="alert" className="payloads-drawer__status">{s.status}</p>}
      </div>
      <footer className="payloads-drawer__footer">
        <HintLine hints={hints} ariaLabel="Payloads shortcuts" />
      </footer>
    </div>
  );
}

/** Payloads (`P`): a drawer on the right edge, built for the host in view. Mounted while unlocked. */
export function PayloadsDrawer() {
  const open = usePayloadsStore((s) => s.open);
  const { engagementId, hostId } = useFillScope();
  const returnFocus = useRef<HTMLElement | null>(null);

  // P toggles the drawer from any unlocked screen. Full-screen Payloads takes focus instead.
  const onFull = useMatch("/payloads") !== null;
  useKeydown((e) => {
    if (!isFreeKey(e) || (e.key !== "p" && e.key !== "P")) return;
    e.preventDefault();
    if (onFull) document.getElementById(GENERATOR_LIST_ID)?.focus();
    else usePayloadsStore.getState().toggle();
  });
  useEffect(() => {
    if (onFull && open) usePayloadsStore.getState().close();
  }, [onFull, open]);

  // A lock unmounts this; the next unlock must not find it open.
  useEffect(() => () => usePayloadsStore.getState().close(), []);
  // Slides in from the edge and back out; full-screen Payloads replaces it (it slides out over the page).
  const [present, drawerRef] = useDrawerPresence<HTMLElement>(open && !onFull);

  // A layout effect: it runs before the body's own (passive) effect takes focus, so it sees where focus was before P.
  useLayoutEffect(() => {
    if (!open) {
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
      returnFocus.current = null;
      return;
    }
    const active = document.activeElement;
    returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, [open]);

  if (!present) return null;
  return (
    <aside ref={drawerRef} aria-label="Payloads" data-hint-surface="" className={`payloads-drawer ${BELOW_TITLE_BAR}`}>
      <DrawerBody engagementId={engagementId} hostId={hostId} />
    </aside>
  );
}
