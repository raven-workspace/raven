import { useCallback, useRef, type ReactNode } from "react";
import { Input } from "../../../ui/index";
import { TransferGenerator } from "../../generators/TransferGenerator/TransferGenerator";
import type { PayloadFit } from "../usePayloadFit";
import { lhostPlaceholder } from "../usePayloadSession/usePayloadSession";
import { usePayloadsStore } from "../usePayloadsStore";
import "./TransferPanel.scss";

/**
 * Transfer in Payloads (drawer and Workbench): the Arsenal's "Transfer a file" generator, moved here. It fills for the
 * host the Payloads host chip picked (there is no second host control), with Payloads' OS and LHOST, and keeps its own
 * keys (⌘↵ copies and logs the target half). Keyed by engagement, as it was in the Arsenal: the file and method stay
 * when you pick another host. `lhostField`: show an LHOST field here (the drawer; the Workbench has one on the left),
 * so the copy guard has somewhere to send a blank IP. Otherwise `focusToken` finds the view's own. In the Workbench the
 * generator's fields go into Raven's read (`fieldsIn`).
 */
export function TransferPanel({ engagementId, hostId, fit, lhostField, focusToken, autoFocus, fieldsIn, lhostInput }: {
  engagementId: string; hostId: string | null; fit: PayloadFit; lhostField?: boolean; focusToken: (token: string) => void; autoFocus?: boolean;
  /** The Workbench's Raven's read, where the generator's File, Folder, LHOST (`lhostInput`) and Port go. */
  fieldsIn?: HTMLElement | null; lhostInput?: ReactNode;
}) {
  const lhostRef = useRef<HTMLInputElement>(null);
  const focus = useCallback((t: string) => (t === "LHOST" && lhostRef.current ? lhostRef.current.focus() : focusToken(t)), [focusToken]);
  return (
    <div className="transfer-panel">
      {lhostField && (
        <label className="transfer-panel__lhost">
          <span className="transfer-panel__token">LHOST</span>
          <Input
            mono aria-label="LHOST" ref={lhostRef} value={fit.lhostInput} placeholder={lhostPlaceholder(fit.settingsLhost)}
            onChange={(e) => usePayloadsStore.getState().setLhost(e.target.value)}
          />
        </label>
      )}
      <TransferGenerator
        key={engagementId} engagementId={engagementId} hostId={hostId} os={fit.os} lhost={fit.lhost} focusToken={focus} autoFocus={autoFocus}
        fieldsIn={fieldsIn} lhostInput={lhostInput}
      />
    </div>
  );
}
