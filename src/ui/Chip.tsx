import type { HTMLAttributes } from "react";
import { cx } from "../lib/cx";
import "./Chip.scss";

/** `accent` only when it means something (held access, confirmed); `warn` for dead, locked or errored. */
export type ChipVariant = "default" | "accent" | "warn";

export interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: ChipVariant;
  mono?: boolean;
  /** `sm`: 18 tall at 11px, for a chip inside a dense row (the Explorer's host rows, design §1.4). */
  size?: "md" | "sm";
}

export function Chip({ variant = "default", mono, size = "md", className, ...rest }: ChipProps) {
  return (
    <span
      data-variant={variant}
      className={cx("chip", variant !== "default" && `chip--${variant}`, mono && "chip--mono", size === "sm" && "chip--sm", className)}
      {...(size === "sm"
        ? { "data-audit-allow": "tiny-text", "data-audit-reason": "Design spec §1.4: chip--sm at 11px, owner decision RAV-249" }
        : {})}
      {...rest}
    />
  );
}
