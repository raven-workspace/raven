import { useId, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cx } from "../lib/cx";
import "./Switch.scss";

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange" | "children" | "role" | "type" | "aria-checked"> {
  on: boolean;
  onChange: (on: boolean) => void;
  /** The text to the switch's right. It names the switch, and clicking it flips the switch. */
  label: ReactNode;
  /** A line under the label, in meta: what the setting does. It describes the switch. */
  note?: ReactNode;
  /** On the row, for the feature's layout. */
  className?: string;
  /** `sm`: a 24×14 track with its label 6 to the right in meta `--muted`, for a dense popover row (the closing
   *  popover's Private, design §2.8). */
  size?: "sm";
}

/**
 * An on/off setting (design §6.2, reused by §6.4): a 32×18 track with its label 12 to the right and an optional note
 * under the label. Not the pressed-state `Toggle`, which is an in-row button.
 */
export function Switch({ on, onChange, label, note, size, className, id, onClick, "aria-describedby": describedBy, ...rest }: SwitchProps) {
  const auto = useId();
  const switchId = id ?? `sw${auto}`;
  const noteId = note ? `${switchId}-note` : undefined;
  return (
    <div className={cx("switch-row", size === "sm" && "switch-row--sm", className)}>
      <button
        {...rest}
        type="button"
        role="switch"
        id={switchId}
        aria-checked={on}
        aria-describedby={[describedBy, noteId].filter(Boolean).join(" ") || undefined}
        className="switch"
        onClick={(e) => {
          onClick?.(e);
          if (!e.defaultPrevented) onChange(!on);
        }}
      >
        <span className="switch__knob" aria-hidden />
      </button>
      <label htmlFor={switchId} className="switch-row__label">
        {label}
      </label>
      {note && (
        <p id={noteId} className="switch-row__note">
          {note}
        </p>
      )}
    </div>
  );
}
