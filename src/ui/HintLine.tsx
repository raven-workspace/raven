import * as Popover from "@radix-ui/react-popover";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isTypingTarget } from "../lib/keys";
import { keyLabel, type Keys } from "../lib/shortcuts";
import { Kbd } from "./Kbd";
import { KeyText } from "./KeyText";
import "./HintLine.scss";
import "./Tooltip.scss";

export interface Hint {
  /** A shortcut (shown for this OS), several as one hint, or a key that is the same everywhere ("Esc", "⌥H"). */
  keys: Keys;
  label: string;
  /** 1 = always shown; higher numbers drop out first. */
  priority: number;
}

/** A hint's keys: one cap per key or chord ("⌃⇧`" is one cap; "⌥H ⌥C" is two side by side). */
export function HintKeys({ keys, className = "hint__keys" }: { keys: Keys; className?: string }) {
  return (
    <span className={className}>
      {keyLabel(keys).split(" ").map((k) => (
        <Kbd key={k}><KeyText keys={k} /></Kbd>
      ))}
    </span>
  );
}

export function HintUnit({ hint }: { hint: Hint }) {
  return (
    <span data-hint className="hint">
      <HintKeys keys={hint.keys} />
      <span>{hint.label}</span>
    </span>
  );
}

/**
 * Requirement: the HintLine must sit in a parent whose width does not depend on the
 * HintLine's own content (a block or grid parent, not an inline/auto-sized one). The line
 * fills that width (`w-full`) and the resize observer watches the parent, so drops never
 * feed back into the measurement.
 *
 * One-line key hints. Shows the top `max` by priority; lowest priority drop out when narrow.
 * A final `?` opens the full list. The `?` key does the same while focus is inside the
 * closest `[data-hint-surface]` ancestor and not in a text field.
 */
export function HintLine({ hints, more, max = 5, ariaLabel }: { hints: Hint[]; /** Listed only in the `?` list, never on the line. */ more?: Hint[]; max?: number; ariaLabel: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [dropped, setDropped] = useState(0);
  const [tick, setTick] = useState(0);

  // Top `max` by priority (stable), then drop order: lowest priority (largest number) first, later ties first.
  const { base, dropOrder } = useMemo(() => {
    const indexed = hints.map((h, i) => ({ h, i }));
    const top = [...indexed].sort((a, b) => a.h.priority - b.h.priority || a.i - b.i).slice(0, max);
    return {
      base: top.sort((a, b) => a.i - b.i),
      dropOrder: [...top].filter((x) => x.h.priority > 1).sort((a, b) => b.h.priority - a.h.priority || b.i - a.i).map((x) => x.i),
    };
  }, [hints, max]);

  const goneSet = new Set(dropOrder.slice(0, dropped));
  const shown = base.filter((x) => !goneSet.has(x.i));

  // New hints or max: start again from the full set (adjusting state during render).
  const [seen, setSeen] = useState({ hints, max });
  if (seen.hints !== hints || seen.max !== max) {
    setSeen({ hints, max });
    setDropped(0);
  }

  // Re-measure after every render: still overflowing means drop one more.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && el.scrollWidth > el.clientWidth && dropped < dropOrder.length) setDropped(dropped + 1);
  }, [dropped, dropOrder.length, tick, seen]);

  // On resize, start again from the full set and let the layout effect trim.
  useEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setDropped(0);
      setTick((t) => t + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey) return;
      const surface = ref.current?.closest("[data-hint-surface]");
      const active = document.activeElement;
      // Innermost surface wins, so nested surfaces never open two lists.
      if (!surface || !active || active.closest("[data-hint-surface]") !== surface || isTypingTarget(active)) return;
      e.preventDefault();
      setOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      ref={ref}
      data-hint-line
      role="group"
      aria-label={ariaLabel}
      className="hint-line"
    >
      {shown.map(({ h, i }) => (
        <HintUnit key={i} hint={h} />
      ))}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label="All shortcuts"
            className="hint-line__more"
          >
            <Kbd>?</Kbd>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={6}
            className="popover-panel"
          >
            {[...hints, ...(more ?? [])].map((h, i) => (
              <HintUnit key={i} hint={h} />
            ))}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
