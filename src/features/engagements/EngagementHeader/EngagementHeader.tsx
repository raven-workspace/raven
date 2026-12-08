import { PencilSimple } from "@phosphor-icons/react";
import { useState } from "react";
import type { Engagement } from "../../../types/engagement";
import { Chip, ChipSet, IconButton } from "../../../ui/index";
import { EngagementDialog } from "../EngagementDialog/EngagementDialog";
import { KIND_LABEL, scopeSummary } from "../format";
import "./EngagementHeader.scss";

/**
 * The old engagement shell's header: name, Edit engagement, and the facts. No Archive: that lives only in the
 * Engagements view's actions menu, so nothing inside an engagement archives it (design §4.9).
 */
export function EngagementHeader({ engagement: e }: { engagement: Engagement }) {
  const [editing, setEditing] = useState(false);
  const scope = scopeSummary(e.scopeCidrs);
  const archived = e.status === "archived";
  return (
    <header className="engagement-header">
      {/* The engagement's edit sits right after its name, not at the pane's far edge: "edit this". */}
      <div className="engagement-header__title-row">
        <h1 title={e.name} className="engagement-header__name">
          {e.name}
        </h1>
        {archived && <span className="engagement-header__archived"><Chip>archived</Chip></span>}
        <IconButton icon={PencilSimple} label="Edit engagement" onClick={() => setEditing(true)} />
      </div>
      <ChipSet className="engagement-header__facts">
        <span>{KIND_LABEL[e.kind]}</span>
        {e.subLabel && <span>{e.subLabel}</span>}
        {e.client && <span>{e.client}</span>}
        {scope && (
          <ul aria-label="Scope" className="engagement-header__scope">
            {e.scopeCidrs.map((c) => (
              <li key={c} className="engagement-header__cidr">
                {c}
              </li>
            ))}
          </ul>
        )}
        {e.domain && (
          <span className="engagement-header__domain">
            <span className="engagement-header__domain-label">Domain</span>
            <span className="engagement-header__domain-value">{e.domain}</span>
          </span>
        )}
      </ChipSet>
      <EngagementDialog open={editing} onOpenChange={setEditing} engagement={e} />
    </header>
  );
}
