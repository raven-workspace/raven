import type { ReactNode } from "react";
import "./ReadItem.scss";

/**
 * One item of Raven's read (design spec §5.5): its label, its control, then the line saying where the value came from
 * (amber when unknown). `field`: the item is one labelled control (an input), so the whole item is its `<label>`.
 */
export function ReadItem({ label, why, unknown, field = false, children }: {
  label: string; why?: ReactNode; unknown?: string | null; field?: boolean; children: ReactNode;
}) {
  const Item = field ? "label" : "div";
  return (
    <Item className="read-item">
      <span className="read-item__label">{label}</span>
      {children}
      {why ? <span className="read-item__why">{why}</span> : unknown && <span className="read-item__unknown">{unknown}</span>}
    </Item>
  );
}
