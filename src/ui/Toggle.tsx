import type { ButtonHTMLAttributes } from "react";
import { cx } from "../lib/cx";
import { type Keys } from "../lib/shortcuts";
import { KeyText } from "./KeyText";
import { Kbd } from "./Kbd";
import "./Toggle.scss";

export interface ToggleProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  on: boolean;
  onChange: (on: boolean) => void;
  /** The shortcut, shown inside the button as an inline key (no cap: the button is already bordered). */
  keys?: Keys;
  /** `sm`: 24px, meta text, for a dense column (the report's Expected flags). */
  size?: "sm";
}

/** An on/off switch: 28px like the other in-row controls, hairline, accent only while on. */
export function Toggle({ on, onChange, keys, size, className, children, ...rest }: ToggleProps) {
  return (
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
}
