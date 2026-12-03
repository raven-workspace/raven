import type { Icon, IconWeight } from "@phosphor-icons/react";
import type { ButtonHTMLAttributes } from "react";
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
}

export function IconButton({
  icon: Glyph,
  label,
  shortcut,
  tone = "default",
  active,
  weight = "regular",
  tooltipSide,
  type = "button",
  className,
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip
      {...(tooltipSide ? { side: tooltipSide } : {})}
      content={
        <>
          <span>{label}</span>
          {shortcut && <span className="tooltip__key"><KeyText keys={shortcut} /></span>}
        </>
      }
    >
      <button
        type={type}
        aria-label={label}
        aria-pressed={active}
        className={cx("icon-button", tone === "destructive" && "icon-button--destructive", className)}
        {...rest}
      >
        <Glyph size={16} weight={weight} aria-hidden />
      </button>
    </Tooltip>
  );
}
