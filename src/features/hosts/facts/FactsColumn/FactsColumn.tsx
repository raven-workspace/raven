import type { ReactNode } from "react";
import { phaseOf } from "../../../../engines/facts/index";
import { isFreeKey, useKeydown } from "../../../../lib/keys";
import { cx } from "../../../../lib/cx";
import type { Host } from "../../../../types/host";
import { InterfaceNudge } from "../../../network/InterfaceNudge/InterfaceNudge";
import { useLog } from "../../../log/queries";
import { CoverageFacts } from "../CoverageFacts/CoverageFacts";
import { HostCredentialsFacts } from "../HostCredentialsFacts/HostCredentialsFacts";
import { IdentityFacts, OtherAccountsFacts } from "../IdentityFacts/IdentityFacts";
import { ServicesFacts } from "../ServicesFacts/ServicesFacts";
import { useFactFolds, type FactGroupId } from "../useFactFolds";
import { VectorsFacts } from "../VectorsFacts/VectorsFacts";
import "./FactsColumn.scss";

/** One order for every host, whatever its phase (design §2.2): groups keep their place, as VS Code's sidebar views do. */
const FACT_ORDER: readonly FactGroupId[] = ["coverage", "services", "credentials", "identity", "vectors", "accounts"];
const BEFORE: readonly FactGroupId[] = ["coverage", "services", "credentials"];
const AFTER: readonly FactGroupId[] = ["identity", "vectors", "accounts"];

/**
 * What's known about the host, in one order (`FACT_ORDER`). The phase, from the host's access and never its board
 * column, only decides which groups start open: before a foothold Coverage, Services and Host Credentials, after it
 * Who am I, Privesc vectors and Other accounts; the others fold to one summary line each. A group opened or folded by
 * hand stays that way for the host whatever the phase (`useFactFolds`). Stacked (narrow windows), every group starts
 * folded. `S` toggles Services from anywhere on the page. `workspace` spaces the groups as the workspace shell's host
 * page does (design §2.2).
 */
export function FactsColumn({ engagementId, host, variant, workspace = false, onOpenEntry }: {
  engagementId: string;
  host: Host;
  variant: "column" | "stacked";
  workspace?: boolean;
  /** Opens a proof entry (a credential result, the identity's source) in the Log. */
  onOpenEntry?: (entryId: string) => void;
}) {
  const phase = phaseOf(host);
  const current = phase === "before" ? BEFORE : AFTER;
  const folds = useFactFolds(host.id, (g) => variant === "column" && current.includes(g));
  const log = useLog(engagementId);
  const entries = (log.data ?? []).filter((e) => e.hostIds.includes(host.id));

  useKeydown((e) => {
    if (!isFreeKey(e) || (e.key !== "s" && e.key !== "S")) return;
    e.preventDefault();
    folds.toggle("services");
  });

  const props = (g: FactGroupId) => ({ open: folds.isOpen(g), onToggle: () => folds.toggle(g) });
  const groups: Record<FactGroupId, ReactNode> = {
    coverage: <CoverageFacts key="coverage" engagementId={engagementId} host={host} {...props("coverage")} />,
    services: <ServicesFacts key="services" engagementId={engagementId} hostId={host.id} entries={entries} {...props("services")} />,
    credentials: <HostCredentialsFacts key="credentials" engagementId={engagementId} host={host} onOpenEntry={onOpenEntry} {...props("credentials")} />,
    identity: <IdentityFacts key="identity" engagementId={engagementId} host={host} onOpenEntry={onOpenEntry} {...props("identity")} />,
    vectors: <VectorsFacts key="vectors" host={host} {...props("vectors")} />,
    accounts: <OtherAccountsFacts key="accounts" engagementId={engagementId} host={host} {...props("accounts")} />,
  };

  return (
    <div aria-label="Facts" role="region" className={cx("facts-column", workspace && "facts-column--workspace")}>
      <InterfaceNudge engagementId={engagementId} host={host} onOpenEntry={onOpenEntry} />
      {FACT_ORDER.map((g) => groups[g])}
    </div>
  );
}
