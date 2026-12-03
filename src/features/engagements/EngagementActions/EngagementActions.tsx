import { Copy, DotsThree, PencilSimple, type Icon } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ariaKeys, shortcut, type Shortcut } from "../../../lib/shortcuts";
import type { Engagement } from "../../../types/engagement";
import { IconButton, KeyText } from "../../../ui/index";
import { MENU, MENU_ITEM, walkMenuItems } from "../../../ui/menu";
import "./EngagementActions.scss";

/** Open's key: Enter, as on a focused card's link (design §4.6). */
const OPEN_KEY = shortcut("↵");

/** One item: its icon (or an empty slot), its label, then its key, if it has one. */
function ActionItem({ icon: Glyph, label, keys, onPick }: { icon?: Icon; label: string; keys?: Shortcut; onPick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-keyshortcuts={keys ? ariaKeys(keys) : undefined}
      className={`${MENU_ITEM} engagement-actions__item`}
      onClick={onPick}
    >
      {Glyph ? <Glyph size={16} aria-hidden className="engagement-actions__icon" /> : <span />}
      <span className="engagement-actions__label">{label}</span>
      {keys ? <span className="engagement-actions__key"><KeyText keys={keys} /></span> : <span />}
    </button>
  );
}

/** Opens a dialog on an engagement from its actions menu; `trigger` is the menu's button, for focus to return to. */
export type OpenEngagementDialog = (e: Engagement, trigger: HTMLElement | null) => void;

export interface EngagementActionsProps {
  engagement: Engagement;
  /**
   * Edit…: the caller opens `EngagementDialog` on the engagement, and gives focus back to `trigger` (the button) when
   * it closes.
   */
  onEdit: OpenEngagementDialog;
  /** Duplicate as new…: the same, opening `EngagementDialog` to create, filled from the engagement. */
  onDuplicate: OpenEngagementDialog;
  /** The trigger's class, for where it sits (a card's name row, a Past row's last cell, the Resume box). */
  className?: string;
}

/**
 * An engagement's actions (design §4.4–4.6): the `DotsThree` button "Actions for <name>" and its menu, the same on an
 * active card, a Past row and the Resume box. Open, Edit…, Duplicate as new…. The menu opens under the button, right
 * edges aligned; ↑↓ walk it, Enter picks, and Esc only closes it, giving focus back to the button. Until an artboard
 * draws it open, it looks like the Lock menu (owner, 2026-12-02).
 *
 * Clicks inside stop here: a Past row opens its engagement on a click, and React bubbles a portal's events to it.
 */
export function EngagementActions({ engagement: e, onEdit, onDuplicate, className }: EngagementActionsProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // A pick opens a page or a dialog, which places focus itself: the menu mustn't put it back on the button.
  const picked = useRef(false);
  const pick = (action: () => void) => {
    picked.current = true;
    setOpen(false);
    action();
  };
  const openDialog = (show: OpenEngagementDialog) => pick(() => show(e, button.current));

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild ref={button}>
        <IconButton
          icon={DotsThree}
          label={`Actions for ${e.name}`}
          aria-haspopup="menu"
          className={className}
          onClick={(ev) => ev.stopPropagation()}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={4}
          role="menu"
          aria-label={`Actions for ${e.name}`}
          onClick={(ev) => ev.stopPropagation()}
          onKeyDown={(ev) => {
            walkMenuItems(ev);
            // A typed character is the menu's while it has focus: the app's one-key shortcuts don't fire under it.
            if (ev.key.length === 1) ev.stopPropagation();
          }}
          onOpenAutoFocus={(ev) => {
            ev.preventDefault();
            (ev.currentTarget as HTMLElement).querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
          }}
          onCloseAutoFocus={(ev) => {
            if (picked.current) ev.preventDefault();
            picked.current = false;
          }}
          className={`${MENU} engagement-actions__menu`}
        >
          <ActionItem label="Open" keys={OPEN_KEY} onPick={() => pick(() => void navigate(`/e/${e.id}`))} />
          <ActionItem icon={PencilSimple} label="Edit…" onPick={() => openDialog(onEdit)} />
          <ActionItem icon={Copy} label="Duplicate as new…" onPick={() => openDialog(onDuplicate)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
