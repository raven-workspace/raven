import { Check, DotsThree, PencilSimple, X } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import { useRef, useState, type KeyboardEvent } from "react";
import type { MapSegment, MapZone as Zone } from "../../../engines/network/map";
import { SEGMENT_NAME, SEGMENT_SHORT, isPublic } from "../../../engines/network/segments";
import type { SegmentSuggestion } from "../../../engines/network/suggest";
import { shortHostLabel } from "../../../lib/hostName";
import type { Host } from "../../../types/host";
import { SEGMENTS, type Segment, type SubnetInput, type SubnetSegment } from "../../../types/network";
import { Button, Chip, IconButton, Tooltip } from "../../../ui/index";
import { MENU, MENU_ITEM, walkMenuItems } from "../../../ui/menu";
import "./MapZone.scss";

/** What a subnet's label menu writes: its segment and name, both at once. */
export type SetSubnet = (cidr: string, input: SubnetInput) => void;

/** Accepting or dismissing what a zone suggests (one subnet, or a part's hosts): its segment and name as set are kept
 *  where the suggestion doesn't carry one. */
export type OnSuggestion = (suggestions: SegmentSuggestion[], zone: Pick<Zone, "name" | "own">) => void;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * A segment's count, in parts: "2 subnets", or with suggestions among them "1 subnet", "1 suggested" (drawn with a dot
 * between them, design spec §5.2).
 */
export function segmentCount(box: Pick<MapSegment, "subnets" | "suggested">): string[] {
  if (box.suggested === 0) return [plural(box.subnets, "subnet")];
  return [...(box.subnets > 0 ? [plural(box.subnets, "subnet")] : []), `${box.suggested} suggested`];
}

/**
 * A segment's box holding more than one subnet (design spec §5.2): the segment's name, then "<n> subnets". Its 2px top
 * edge brightens with trust. The subnets nest inside it, each a `MapZone`.
 */
export function SegmentBox({ box }: { box: MapSegment }) {
  return (
    <section
      aria-label={SEGMENT_NAME[box.segment]}
      data-segment={box.segment}
      className="map-zone map-zone--segment"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
    >
      <header className="map-zone__label">
        <span className="map-zone__segment">{SEGMENT_NAME[box.segment]}</span>
        <span className="map-zone__meta">
          {segmentCount(box).map((part, i) => (
            <span key={part}>
              {i > 0 && <span aria-hidden className="map-zone__dot">·</span>}
              {i > 0 && <span className="map-zone__sr-only">, </span>}
              {part}
            </span>
          ))}
        </span>
      </header>
    </section>
  );
}

/**
 * A subnet's box. With no segment: its CIDR, then the host count, or "via <pivot>" for a tunnel's subnet; a tunnel
 * subnet with no hosts yet still shows, so the next network is on the map before anything in it is found. Alone in
 * its segment it is the segment's box (the segment's name, then its CIDR); with others it nests inside it (its name,
 * then its CIDR). A whole subnet's label has a menu (`DotsThree`) that sets its segment and renames it.
 */
export function MapZone({ zone, pivot, onSet, onAccept, onDismiss }: {
  zone: Zone;
  pivot: Host | undefined;
  onSet: SetSubnet;
  onAccept: OnSuggestion;
  onDismiss: OnSuggestion;
}) {
  const [renaming, setRenaming] = useState(false);
  const n = zone.hostIds.length;
  const meta = pivot ? `via ${shortHostLabel(pivot)}` : `${n} ${n === 1 ? "host" : "hosts"}`;
  const box = zone.segment && !zone.nested;
  const label = zone.name ?? zone.cidr ?? "No IP";
  const ariaLabel = box ? SEGMENT_NAME[zone.segment!] : label;
  const cidr = zone.cidr;
  const set = (input: Partial<SubnetInput>) => {
    if (!cidr) return;
    onSet(cidr, { segment: zone.own, name: zone.name, ...input });
  };
  const suggestions = zone.suggestions;
  const suggested = suggestions.length > 0;
  // A suggested segment draws the box as suggested; a suggested name alone (AD) leaves it as it is.
  const segmentSuggested = suggestions.some((x) => x.segment !== null);
  // A suggested name (AD) shows faint where the subnet's name goes until it is accepted.
  const suggestedName = zone.name ? undefined : suggestions.find((x) => x.name)?.name;
  const lead = (
    <>
        {box && <span className="map-zone__segment">{SEGMENT_NAME[zone.segment!]}</span>}
        {renaming && cidr ? (
          <RenameInput
            name={zone.name ?? ""}
            cidr={cidr}
            onDone={(name) => {
              setRenaming(false);
              if (name !== null && name !== (zone.name ?? "")) set({ name: name.trim() || null });
            }}
          />
        ) : zone.name ? (
          <span className="map-zone__name">{zone.name}</span>
        ) : (
          suggestedName && <span className="map-zone__meta">{suggestedName}</span>
        )}
        <span className={cidr ? "map-zone__cidr" : "map-zone__meta"}>{cidr ?? "No IP"}</span>
        {!zone.segment && <span className="map-zone__meta">{meta}</span>}
    </>
  );
  return (
    <section
      aria-label={ariaLabel}
      data-segment={zone.segment && !zone.nested ? zone.segment : undefined}
      data-suggested={segmentSuggested ? "" : undefined}
      className={`map-zone${box ? " map-zone--segment" : ""}${zone.nested ? " map-zone--nested" : ""}`}
      style={{ left: zone.x, top: zone.y, width: zone.w, height: zone.h }}
    >
      {suggested ? (
        // A suggested segment or name: Accept or Dismiss it first. The subnet's menu comes back once it is settled. Nested, the
        // suggestion shares the label's row, as the artboard draws Workstations; alone in its box, it takes a line
        // under the label, which the map makes room for.
        <header className={`map-zone__label ${zone.nested ? "map-zone__label--suggested" : "map-zone__label--below"}`}>
          <span className="map-zone__lead">{lead}</span>
          <Suggested
            suggestions={suggestions}
            target={zone.name ?? cidr ?? "No IP"}
            name={suggestedName}
            onAccept={() => onAccept(suggestions, zone)}
            onDismiss={() => onDismiss(suggestions, zone)}
          />
        </header>
      ) : (
        <header className="map-zone__label">
          {lead}
          {cidr && !zone.part && (
            <SubnetMenu zone={zone} cidr={cidr} onSegment={(segment) => set({ segment: toStore(zone, cidr, segment) })} onRename={() => setRenaming(true)} />
          )}
        </header>
      )}
      {n === 0 && <p className="map-zone__empty">No hosts yet</p>}
    </section>
  );
}

/**
 * A suggestion's part of the label row (design spec §5.2, Segment suggestions): a small chip "Suggested: Internal",
 * the reason (truncating; its tooltip lists the evidence), Accept, and Dismiss, which keeps the subnet (or the host)
 * out of every segment until one is set by hand. A suggested name alone (AD; owner, 2026-12-08) has no chip: the name
 * shows faint in the label, and Dismiss keeps it from coming back.
 */
function Suggested({ suggestions, target, name, onAccept, onDismiss }: {
  suggestions: SegmentSuggestion[];
  target: string;
  /** The name suggested, shown faint in the label. */
  name: string | undefined;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  // A part can hold more than one suggested host: the first one's reason, and everything's evidence.
  const [suggestion] = suggestions;
  const evidence = `Evidence: ${[...new Set(suggestions.flatMap((x) => x.evidence))].join("; ")}`;
  const segment = suggestion.segment ? SEGMENT_SHORT[suggestion.segment] : null;
  const what = [segment, name !== undefined && `name ${name}`].filter(Boolean).join(" and ");
  return (
    <span className={`map-zone__suggest${segment ? "" : " map-zone__suggest--name"}`}>
      {segment && <Chip size="sm">Suggested: {segment}</Chip>}
      {/* Focusable, so the keyboard opens the evidence too; a screen reader hears it from the hidden text. */}
      <Tooltip content={evidence}>
        <span className="map-zone__why" tabIndex={0}>
          {suggestion.reason}
          <span className="map-zone__sr-only">. {evidence}</span>
        </span>
      </Tooltip>
      <Button size="sm" aria-label={`Accept ${what} for ${target}`} onClick={onAccept}>Accept</Button>
      <IconButton icon={X} label="Dismiss suggestion" onClick={onDismiss} />
    </span>
  );
}

/**
 * What the subnet's row stores for a segment picked from its menu. No segment (a private subnet's) stores `none`, as
 * Dismiss does, so neither the path's suggestion nor a scope label gives it one again until one is set by hand (RAV-314).
 * Public on a public subnet is the Public rule's own answer and needs no row, unless a wider range (a scope label on a
 * /16) would give the subnet another segment: then `none` clears that, leaving the rule.
 */
function toStore(zone: Zone, cidr: string, segment: Segment | null): SubnetSegment | null {
  if (segment === null) return "none";
  if (segment !== "public" || !isPublic(cidr)) return segment;
  return zone.inherited !== null && zone.inherited !== "public" ? "none" : null;
}

/**
 * Rename in place, as VS Code's Explorer does: the name selected, ↵ or leaving the field keeps it, Esc puts it back.
 * Blank clears the name.
 */
function RenameInput({ name, cidr, onDone }: { name: string; cidr: string; onDone: (name: string | null) => void }) {
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(e.currentTarget.value);
    else if (e.key === "Escape") finish(null);
  };
  return (
    <input
      aria-label={`Name for ${cidr}`}
      defaultValue={name}
      maxLength={40}
      placeholder="Name"
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={onKeyDown}
      onBlur={(e) => finish(e.currentTarget.value)}
      className="map-zone__rename"
    />
  );
}

/**
 * A subnet's label menu: its segment (Public, DMZ, Internal, or none for a private subnet; a public one is Public
 * unless set otherwise), then Rename…. Until an artboard draws it open, it looks like the engagement actions menu.
 * ↑↓ walk it, ↵ picks, Esc only closes it.
 */
function SubnetMenu({ zone, cidr, onSegment, onRename }: {
  zone: Zone;
  cidr: string;
  onSegment: (segment: Segment | null) => void;
  onRename: () => void;
}) {
  const [open, setOpen] = useState(false);
  const picked = useRef(false);
  const pick = (action: () => void) => {
    picked.current = true;
    setOpen(false);
    action();
  };
  const isPub = isPublic(cidr);
  const options: { segment: Segment | null; label: string }[] = [
    ...SEGMENTS.map((s) => ({ segment: s, label: SEGMENT_SHORT[s] })),
    ...(isPub ? [] : [{ segment: null, label: "No segment" }]),
  ];
  const name = `Actions for ${zone.name ?? cidr}`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton icon={DotsThree} label={name} aria-haspopup="menu" className="map-zone__menu" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={4}
          role="menu"
          aria-label={name}
          onKeyDown={(ev) => {
            walkMenuItems(ev);
            // A typed character is the menu's while it has focus: the app's one-key shortcuts don't fire under it.
            if (ev.key.length === 1) ev.stopPropagation();
          }}
          onOpenAutoFocus={(ev) => {
            ev.preventDefault();
            (ev.currentTarget as HTMLElement).querySelector<HTMLButtonElement>("[role^=menuitem]")?.focus();
          }}
          onCloseAutoFocus={(ev) => {
            if (picked.current) ev.preventDefault();
            picked.current = false;
          }}
          className={`${MENU} map-zone-menu`}
        >
          {options.map((o) => {
            const on = zone.segment === o.segment;
            return (
              <button
                key={o.label}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                className={`${MENU_ITEM} map-zone-menu__item`}
                onClick={() => pick(() => !on && onSegment(o.segment))}
              >
                {on ? <Check size={16} aria-hidden className="map-zone-menu__icon" /> : <span />}
                <span>{o.label}</span>
              </button>
            );
          })}
          <div role="separator" className="map-zone-menu__rule" />
          <button type="button" role="menuitem" className={`${MENU_ITEM} map-zone-menu__item`} onClick={() => pick(onRename)}>
            <PencilSimple size={16} aria-hidden className="map-zone-menu__icon" />
            <span>Rename…</span>
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
