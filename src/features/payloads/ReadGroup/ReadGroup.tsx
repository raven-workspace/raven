import { cx } from "../../../lib/cx";
import { labelClass } from "../../../ui/index";
import "./ReadGroup.scss";

/** The generator's own settings under Raven's read (design spec §5.5): a 1px rule (24 above, 16 below), then their section-label. */
export function ReadGroup({ title }: { title: string }) {
  return <h2 className={cx(labelClass, "read-group")}>{title}</h2>;
}
