import { useLayoutEffect, useRef } from "react";
import "./CardOutline.scss";

/** One entry of "On this card": the element it scrolls to, its number ("" for none) and its title. */
export interface CardOutlineEntry { id: string; number: string; title: string }

/**
 * "On this card" (design spec §5.4), the Manual's outline column for a card: its commands, numbered, then "Also in
 * Raven", on a hairline track. A lime bar slides to the entry in view, which reads --fg. A click scrolls to it.
 * `follow`: the list's own scroller (the aside) keeps the current entry in view under its sticky label.
 */
export function CardOutline({ entries, current, onPick, follow = false }: {
  entries: CardOutlineEntry[]; current: number; onPick: (index: number) => void; follow?: boolean;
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
    <div ref={listRef} className="card-outline">
      <span aria-hidden className="card-outline__track" />
      <span ref={barRef} aria-hidden hidden className="card-outline__bar" />
      <ul className="card-outline__list">
        {entries.map((o, i) => (
          <li key={o.id} className="card-outline__item">
            <button
              type="button" data-index={i} aria-current={i === current ? "location" : undefined} onClick={() => onPick(i)}
              className="card-outline__entry"
            >
              <span className="card-outline__number">{o.number}</span>
              <span className="card-outline__text">{o.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
