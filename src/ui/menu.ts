import type { KeyboardEvent } from "react";
import "./menu.scss";

/**
 * The app's small popover menus (the report's tab menus and block menu, the terminal's Split pane menu): a popover of
 * text items with `role="menu"`. These are the popover's class and its items' classes, and the keys that walk it.
 */
export const MENU = "popover-menu";
/** A text item in one of them. */
export const MENU_ITEM = "popover-menu__item";
/** An item naming something long (a page, a session): cut short, never wrapped. */
export const MENU_ITEM_PAGE = "popover-menu__item popover-menu__item--page";
/** A destructive item (Delete): amber on hover and keyboard focus. */
export const MENU_ITEM_DESTRUCTIVE = "popover-menu__item popover-menu__item--destructive";

/** ↑↓ walk a menu's items (radio and checkbox items too), wrapping; Home and End go to the first and last. */
export function walkMenuItems(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]")];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
  if (to === undefined || items.length === 0) return;
  e.preventDefault();
  items[(to + items.length) % items.length]?.focus();
}
