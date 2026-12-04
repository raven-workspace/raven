import type { ReactNode } from "react";
import { cx } from "../../../lib/cx";
import { labelClass } from "../../../ui/index";
import "./ReadItem.scss";

/**
 * One item of Raven's read (design spec §5.5): its label, its control, then the line saying where the value came from
 * (amber when unknown).
 */
export function ReadItem({ label, why, unknown, children }: { label: string; why?: ReactNode; unknown?: string | null; children: ReactNode }) {
  return (
    <div className="read-item">
      <span className="read-item__label">{label}</span>
      {children}
      {why ? <span className="read-item__why">{why}</span> : unknown && <span className="read-item__unknown">{unknown}</span>}
    </div>
  );
}

/** The generator's own settings under Raven's read: a 1px rule (24 above, 16 below), then their section-label. */
export function ReadGroup({ title }: { title: string }) {
  return <h2 className={cx(labelClass, "read-group")}>{title}</h2>;
}
