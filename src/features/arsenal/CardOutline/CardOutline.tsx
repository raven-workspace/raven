import { OutlineItem, OutlineTrack } from "../../manual/OutlineTrack/OutlineTrack";
import "./CardOutline.scss";

/** One entry of "On this card": the element it scrolls to, its number ("" for none) and its title. */
export interface CardOutlineEntry { id: string; number: string; title: string }

/**
 * "On this card" (design spec §5.4), the Manual's outline for a card: its commands, numbered, then "Also in Raven", on
 * the outline track. A click scrolls to the entry. `follow`: the aside keeps the current entry in view.
 */
export function CardOutline({ entries, current, onPick, follow = false }: {
  entries: CardOutlineEntry[]; current: number; onPick: (index: number) => void; follow?: boolean;
}) {
  return (
    <OutlineTrack current={current} entries={entries} follow={follow}>
      {entries.map((o, i) => (
        <OutlineItem key={o.id} index={i} current={current} onPick={onPick} className="card-outline__entry">
          <span className="card-outline__number">{o.number}</span>
          <span className="outline-track__text">{o.title}</span>
        </OutlineItem>
      ))}
    </OutlineTrack>
  );
}
