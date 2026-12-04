import { useRef, type KeyboardEvent } from "react";
import type { GeneratorId } from "../../../engines/payloads/types";
import { TabMarker } from "../../../ui/TabMarker";
import { GENERATOR_LIST_ID, GENERATORS } from "../usePayloadSession/usePayloadSession";
import { usePayloadsStore } from "../usePayloadsStore";
import "./GeneratorTabs.scss";

/**
 * The Workbench's generator tabs (design spec §5.5): underline tabs at the top of the generator column, ⌥1–⌥6 in their
 * tooltips. One Tab stop: ←→ move and pick (wrapping), Home and End jump, ↵ or ↓ goes into the generator. P focuses the
 * picked tab (the list's id; focusing the list itself hands focus to the picked tab). Every tab controls the one
 * generator panel, `panelId` (`role="tabpanel"`, named by the picked tab), as the report's tabs do.
 */
/** A generator tab's element id, which the panel names in `aria-labelledby`. */
export const generatorTabId = (panelId: string, id: GeneratorId) => `${panelId}-${id}`;

export function GeneratorTabs({ generator, panelId, onEnter }: { generator: GeneratorId; panelId: string; onEnter: () => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const pick = (i: number) => {
    usePayloadsStore.getState().setGenerator(GENERATORS[i]!.id);
    refs.current[i]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const last = GENERATORS.length - 1;
    const to = e.key === "ArrowRight" ? (i === last ? 0 : i + 1) : e.key === "ArrowLeft" ? (i === 0 ? last : i - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to !== null) {
      e.preventDefault();
      pick(to);
    } else if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      onEnter();
    }
  };
  return (
    <div
      id={GENERATOR_LIST_ID} role="tablist" aria-label="Generator" tabIndex={-1}
      onFocus={(e) => {
        if (e.target === e.currentTarget) refs.current[GENERATORS.findIndex((g) => g.id === generator)]?.focus();
      }}
      className="generator-tabs"
    >
      <TabMarker className="generator-tabs__marker" />
      {GENERATORS.map((g, i) => (
        // A native title, as the artboard and the drawer's tabs have: a Radix tooltip opens on focus and takes the first
        // Esc, so P then Esc would no longer leave in one press. The artboard's "Shell · ⌥1" joins with " · ", which
        // DESIGN.md bars; "Shell (⌥1)" is the app's own form for a native title with its key (RAV-299).
        <button
          key={g.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          id={generatorTabId(panelId, g.id)} type="button" role="tab" aria-selected={generator === g.id} aria-controls={panelId} tabIndex={generator === g.id ? 0 : -1} title={`${g.label} (⌥${i + 1})`}
          onClick={() => pick(i)} onKeyDown={(e) => onKey(e, i)}
          className="generator-tabs__tab"
        >
          {g.label}
        </button>
      ))}
    </div>
  );
}
