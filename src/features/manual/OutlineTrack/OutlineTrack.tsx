import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cx } from "../../../lib/cx";
import "./OutlineTrack.scss";

/**
 * An outline's track and bar, shared by the Manual's "On this page", the Arsenal's "On this card" and the Engagement
 * checklist's "On this checklist": the entries (`children`, each an `OutlineItem`) on a hairline track, and a
 * lime bar that slides to entry `current`. `entries`: what the list shows; a new list places the bar again. `follow`:
 * the list's own scroller (the aside) keeps the current entry in view under its sticky label.
 */
export function OutlineTrack({ current, entries, follow = false, children }: {
  current: number; entries: readonly unknown[]; follow?: boolean; children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);

  // The bar is placed straight on the DOM: it moves with every change of entry and needs no re-render.
  useLayoutEffect(() => {
    const list = listRef.current;
    const bar = barRef.current;
    if (!list || !bar) return;
    const place = () => {
      const el = list.querySelector<HTMLElement>(`[data-index="${current}"]`);
      bar.hidden = !el;
      if (!el) return;
      const r = el.getBoundingClientRect();
      bar.style.transform = `translateY(${r.top - list.getBoundingClientRect().top}px)`;
      bar.style.height = `${r.height}px`;
    };
    place();
    const scroller = follow ? list.closest("aside") : null;
    const el = list.querySelector<HTMLElement>(`[data-index="${current}"]`);
    if (scroller && el) {
      const s = scroller.getBoundingClientRect();
      // The aside's sticky label covers its top: an entry under it is out of view.
      const top = Math.max(s.top, scroller.querySelector("[data-outline-head]")?.getBoundingClientRect().bottom ?? s.top);
      const r = el.getBoundingClientRect();
      if (r.top < top) scroller.scrollTop -= top - r.top;
      else if (r.bottom > s.bottom) scroller.scrollTop += r.bottom - s.bottom;
    }
    // The disclosure's list measures 0 until it is laid out; a wrapped entry moves the ones below it.
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place);
    ro.observe(list);
    return () => ro.disconnect();
  }, [current, entries, follow]);

  return (
    <div ref={listRef} className="outline-track">
      <span aria-hidden className="outline-track__line" />
      <span ref={barRef} aria-hidden hidden data-testid="section-indicator" className="outline-track__bar" />
      <ul className="outline-track__list">{children}</ul>
    </div>
  );
}

/**
 * One entry of an outline on the track: a button that reads --fg while it is entry `current`, and calls `onPick` with
 * its index. `className` sets the entry's own columns and colour.
 */
export function OutlineItem({ index, current, onPick, className, children }: {
  index: number; current: number; onPick: (index: number) => void; className?: string; children: ReactNode;
}) {
  return (
    <li className="outline-track__item">
      <button
        type="button" data-index={index} aria-current={index === current ? "location" : undefined} onClick={() => onPick(index)}
        className={cx("outline-track__entry", className)}
      >
        {children}
      </button>
    </li>
  );
}
