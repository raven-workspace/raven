import { useRef, type KeyboardEvent } from "react";
import { cx } from "../lib/cx";
import "./SegmentedControl.scss";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** The id of the element that names the group. */
  "aria-labelledby"?: string;
  "aria-label"?: string;
  /** The id of the element that describes the group. */
  "aria-describedby"?: string;
  className?: string;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * One choice of a few, side by side (design §6.4, Part of the AD set): a radiogroup in a hairline track, the chosen
 * option raised on --surface-hi. One tab stop; the arrow keys move the choice and wrap, Home and End jump to the ends,
 * as a native radio group.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className,
  "aria-labelledby": labelledBy,
  "aria-label": label,
  "aria-describedby": describedBy,
}: SegmentedControlProps<T>) {
  const group = useRef<HTMLDivElement>(null);

  function choose(i: number) {
    const next = options[i];
    if (!next) return;
    onChange(next.value);
    group.current?.querySelectorAll<HTMLElement>("[role=radio]")[i]?.focus();
  }

  function onKeyDown(e: KeyboardEvent, i: number) {
    const step = STEP[e.key];
    const n = options.length;
    if (step !== undefined) choose((i + step + n) % n);
    else if (e.key === "Home") choose(0);
    else if (e.key === "End") choose(n - 1);
    else return;
    e.preventDefault();
  }

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-label={label}
      aria-describedby={describedBy}
      className={cx("segmented", className)}
    >
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className="segmented__option"
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
