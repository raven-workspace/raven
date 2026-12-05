import { Check, X } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { cx } from "../lib/cx";
import { useEscapeWhile } from "../lib/keys";
import { fieldLabelClass } from "./Label";
import { Tooltip } from "./Tooltip";
import "./controls.scss";
import "./HostsCombobox.scss";

/** A host as the combobox needs it: its id, its name, and its IP when it has one. */
export interface ComboboxHost {
  id: string;
  name: string;
  ip?: string | null;
  /** The tag's tooltip, when `name` is shortened (the full name). Defaults to `name`. */
  title?: string;
}

export interface HostsComboboxProps {
  /** Every host the field can link, in board order. */
  hosts: ComboboxHost[];
  /** The linked hosts' ids, in the order they were linked. */
  linked: string[];
  onLinked: (ids: string[]) => void;
  /** The field's visible label, which also names the combobox. */
  label?: string;
  /** The verb on a tag's X: "Unlink" where hosts are linked (the Log entry tab), "Remove" in the finding form. */
  removeVerb?: "Unlink" | "Remove";
  className?: string;
}

/** Typing filters by name or IP, case aside. */
function matches(host: ComboboxHost, query: string) {
  const q = query.trim().toLowerCase();
  return !q || host.name.toLowerCase().includes(q) || (host.ip ?? "").toLowerCase().includes(q);
}

/**
 * The hosts multiselect combobox (design spec §2.5, Hosts field): the linked hosts as tags, then a bare input that
 * finds a host, in one control-styled field that grows a line when the tags wrap. A click or typing opens the list
 * under it, of every host in board order (filtered by name or IP), a Check on the linked ones. ↑↓ move the highlight,
 * ↩ links or unlinks the highlighted host and keeps the list open, ⌫ in the empty input unlinks the last tag, and Esc
 * closes the list and does nothing else. Focus stays in the input throughout; the list follows it with
 * `aria-activedescendant`.
 */
export function HostsCombobox({ hosts, linked, onLinked, label = "Hosts", removeVerb = "Unlink", className }: HostsComboboxProps) {
  const labelId = useId();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const byId = new Map(hosts.map((h) => [h.id, h]));
  const tags = linked.flatMap((id) => byId.get(id) ?? []);
  const shown = hosts.filter((h) => matches(h, query));
  const at = Math.min(active, shown.length - 1);
  const expanded = open && shown.length > 0;
  const optionId = (i: number) => `${listId}-${i}`;

  // Esc with the list open closes only the list: it never reaches the tab, so the draft stays.
  useEscapeWhile(expanded, () => setOpen(false));

  // The highlighted row scrolls into view within the list only.
  useEffect(() => {
    if (!expanded) return;
    listRef.current?.children[at]?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, at]);

  const toggle = (host: ComboboxHost) => {
    onLinked(linked.includes(host.id) ? linked.filter((id) => id !== host.id) : [...linked, host.id]);
    // A filtered pick clears the query, and the highlight stays on the host just toggled.
    if (query) {
      setQuery("");
      setActive(Math.max(0, hosts.indexOf(host)));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else if (shown.length > 0) setActive(Math.max(0, Math.min(shown.length - 1, at + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter") {
      // ↩ belongs to the combobox here, never to the form around it.
      e.preventDefault();
      e.stopPropagation();
      if (!expanded) setOpen(true);
      else if (shown[at]) toggle(shown[at]);
    } else if (e.key === "Backspace" && e.currentTarget.value === "" && tags.length > 0) {
      // The last tag drawn, not the last id: a link to a host not (yet) in the list has no tag to unlink.
      e.preventDefault();
      const last = tags.at(-1)!.id;
      onLinked(linked.filter((id) => id !== last));
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  // A press anywhere on the field but a tag's unlink button focuses the input and opens the list.
  const onFieldMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.target !== inputRef.current) e.preventDefault();
    inputRef.current?.focus();
    setOpen(true);
  };

  return (
    <div className={cx("hosts-combobox", className)}>
      <span id={labelId} className={fieldLabelClass}>
        {label}
      </span>
      <div className="hosts-combobox__anchor">
        <div
          role="combobox"
          aria-expanded={expanded}
          aria-haspopup="listbox"
          aria-labelledby={labelId}
          aria-owns={expanded ? listId : undefined}
          className="control hosts-combobox__field"
          onMouseDown={onFieldMouseDown}
        >
          {tags.map((h) => (
            <span key={h.id} className="hosts-combobox__tag">
              {/* The title sits on the name only, so the unlink button shows just its own tooltip. */}
              <span className="hosts-combobox__tag-name" title={h.title ?? h.name}>
                {h.name}
              </span>
              <Tooltip content={`${removeVerb} ${h.name}`}>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`${removeVerb} ${h.name}`}
                  className="hosts-combobox__unlink"
                  data-audit-allow="small-target"
                  data-audit-reason="Design spec §2.5, Hosts field: a 16px remove button inside a 24px tag; ⌫ in the input unlinks from the keyboard"
                  // The input keeps focus, so ⌫ and typing still go to it.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onLinked(linked.filter((id) => id !== h.id))}
                >
                  <X size={12} aria-hidden />
                </button>
              </Tooltip>
            </span>
          ))}
          <input
            ref={inputRef}
            className="hosts-combobox__input"
            aria-label="Find a host"
            aria-autocomplete="list"
            aria-controls={expanded ? listId : undefined}
            aria-activedescendant={expanded ? optionId(at) : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={tags.length > 0 ? undefined : "Link hosts"}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              setOpen(true);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setOpen(false)}
          />
        </div>
        {expanded && (
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-multiselectable="true"
            aria-labelledby={labelId}
            className="hosts-combobox__list"
            // A press on the list never takes focus from the input.
            onMouseDown={(e) => e.preventDefault()}
          >
            {shown.map((h, i) => {
              const on = linked.includes(h.id);
              return (
                <li
                  key={h.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={on}
                  data-highlighted={i === at ? "" : undefined}
                  className="hosts-combobox__option"
                  onMouseMove={() => i !== at && setActive(i)}
                  onClick={() => toggle(h)}
                >
                  <span className="hosts-combobox__option-text">
                    <span className="hosts-combobox__option-name">{h.name}</span>
                    {h.ip && h.ip !== h.name && <span className="hosts-combobox__option-ip"> {h.ip}</span>}
                  </span>
                  {on && <Check size={16} aria-hidden className="hosts-combobox__check" />}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
