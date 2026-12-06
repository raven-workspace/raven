import type { ButtonHTMLAttributes } from "react";
import { cx } from "../lib/cx";
import { type Keys } from "../lib/shortcuts";
import { KeyText } from "./KeyText";
import { Kbd } from "./Kbd";
import { Tooltip } from "./Tooltip";
import "./Toggle.scss";

interface ToggleBaseProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  on: boolean;
  onChange: (on: boolean) => void;
  /** The shortcut, shown inside the button as an inline key (no cap: the button is already bordered). */
  keys?: Keys;
  /** `sm`: 24px, meta text, for a dense row (the report's Expected flags, the terminal panel's header). */
  size?: "sm";
}

/**
 * The shortcut shown only in a tooltip, for a toggle too small to carry its key (the terminal panel's Session Capture,
 * design spec §2.3). `label` is the tooltip's text, as IconButton's `label` is: plain text, so an icon among the
 * button's children never lands in the tooltip.
 */
type ToggleShortcut = { shortcut: Keys; label: string } | { shortcut?: never; label?: never };

export type ToggleProps = ToggleBaseProps & ToggleShortcut;

/** An on/off switch: 28px like the other in-row controls, hairline, accent only while on. */
export function Toggle({ on, onChange, keys, shortcut, label, size, className, children, ...rest }: ToggleProps) {
  const button = (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={cx("toggle", size === "sm" && "toggle--sm", className)}
      {...rest}
    >
      {children}
      {keys && (
        <Kbd variant="inline" aria-hidden>
          <KeyText keys={keys} />
        </Kbd>
      )}
    </button>
  );
  if (!shortcut) return button;
  return (
    <Tooltip
      content={
        <>
          <span>{label}</span>
          <span className="tooltip__key"><KeyText keys={shortcut} /></span>
        </>
      }
    >
      {button}
    </Tooltip>
  );
}
