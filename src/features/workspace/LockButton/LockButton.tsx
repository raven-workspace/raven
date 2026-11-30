import { Lock } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ariaKeys, SHORTCUTS, type Shortcut } from "../../../lib/shortcuts";
import { IconButton, KeyText } from "../../../ui/index";
import { MENU, MENU_ITEM, MENU_ITEM_DESTRUCTIVE, walkMenuItems } from "../../../ui/menu";
import "./LockButton.scss";

/**
 * The rail's Lock button (design spec §1.2, with the README's owner override for RAV-83): a click locks, as ⌘L does.
 * Its context menu (right-click, the keyboard's menu key or ⇧F10) offers Lock and Lock and clear, which also wipes
 * every terminal session's scrollback (⌥⌘L). Esc closes the menu and gives focus back to the button.
 */
export function LockButton({ onLock, onLockAndClear }: { onLock: () => void; onLockAndClear: () => void }) {
  const [open, setOpen] = useState(false);
  // The button the menu opened from, for Esc to give focus back to.
  const button = useRef<HTMLButtonElement | null>(null);
  // A pick locks, which unmounts the app: focus has nowhere to go back to.
  const picked = useRef(false);
  const pick = (action: () => void) => {
    picked.current = true;
    setOpen(false);
    action();
  };
  const openMenu = (e: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => {
    e.preventDefault();
    button.current = e.currentTarget;
    setOpen(true);
  };
  const item = (label: string, keys: Shortcut, className: string, action: () => void) => (
    <button type="button" role="menuitem" aria-keyshortcuts={ariaKeys(keys)} className={`${className} lock-button__item`} onClick={() => pick(action)}>
      <span>{label}</span>
      <span className="lock-button__key"><KeyText keys={keys} /></span>
    </button>
  );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <IconButton
          icon={Lock}
          label="Lock"
          shortcut={SHORTCUTS.lock}
          tooltipSide="right"
          aria-keyshortcuts={ariaKeys(SHORTCUTS.lock)}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={onLock}
          onContextMenu={openMenu}
          onKeyDown={(e) => {
            if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) openMenu(e);
          }}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="end"
          sideOffset={4}
          role="menu"
          aria-label="Lock"
          onKeyDown={walkMenuItems}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!picked.current) button.current?.focus();
            picked.current = false;
          }}
          className={MENU}
        >
          {item("Lock", SHORTCUTS.lock, MENU_ITEM, onLock)}
          {/* It wipes every session's scrollback: destructive, so amber on hover and focus. */}
          {item("Lock and clear", SHORTCUTS.lockAndClear, MENU_ITEM_DESTRUCTIVE, onLockAndClear)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
