import type { Icon, IconWeight } from "@phosphor-icons/react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../lib/cx";
import type { Keys } from "../lib/shortcuts";
import { KeyText } from "./KeyText";
import { Tooltip } from "./Tooltip";
import "./IconButton.scss";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: Icon;
  label: string;
  /** Shown in the tooltip: a shortcut (for this OS) or a key that is the same everywhere. */
  shortcut?: Keys;
  tone?: "default" | "destructive";
  active?: boolean;
  /** The glyph's weight: regular, or fill for a state the icon itself shows (the status bar's Bell while unread). */
  weight?: IconWeight;
  /** Where the tooltip opens; above by default (the rail's open to the right). */
  tooltipSide?: "top" | "right" | "bottom" | "left";
  /** The glyph's size in px: 16 by default; 18 for a status icon (a checklist step's status, design spec §2.2). */
  iconSize?: number;
  /** The tooltip, when it says more than the label (what a click and an ⌥-click do); the label stays the aria-label. */
  tooltip?: ReactNode;
}

export function IconButton({
  icon: Glyph,
  label,
  shortcut,
  tone = "default",
  active,
  weight = "regular",
  tooltipSide,
  iconSize = 16,
  tooltip,
  type = "button",
  className,
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip
      {...(tooltipSide ? { side: tooltipSide } : {})}
      content={
        tooltip ?? (
          <>
            <span>{label}</span>
            {shortcut && <span className="tooltip__key"><KeyText keys={shortcut} /></span>}
          </>
        )
      }
    >
      <button
        type={type}
        aria-label={label}
        aria-pressed={active}
        className={cx("icon-button", tone === "destructive" && "icon-button--destructive", className)}
        {...rest}
      >
        <Glyph size={iconSize} weight={weight} aria-hidden />
      </button>
    </Tooltip>
  );
}
