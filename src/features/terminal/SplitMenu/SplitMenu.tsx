import { SquareSplitHorizontal } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import { useRef, useState } from "react";
import { sessionLabel, sessionTitle } from "../../../engines/terminal/panel";
import { IconButton } from "../../../ui/index";
import { MENU, MENU_ITEM, MENU_ITEM_PAGE, walkMenuItems } from "../../../ui/menu";
import type { SessionInfo } from "../../../types/terminal";
import "./SplitMenu.scss";

/**
 * The terminal header's Split pane button (design spec §2.3): a menu of what the split pane can show, the open
 * sessions other than the main pane's (a pane never mirrors another), then New terminal. Picking one shows it in the
 * split pane, which takes focus; Esc closes the menu and gives focus back to the button.
 */
export function SplitMenu({
  sessions,
  selected,
  split,
  onPick,
}: {
  sessions: readonly SessionInfo[];
  /** The main pane's session, left out of the menu. */
  selected: string | null;
  /** The split pane's session, marked in the menu. */
  split: string | null;
  /** A session's id, or null for a new one. */
  onPick: (sessionId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  // A pick moves focus into the split pane, so the menu mustn't put it back on the button as it closes.
  const picked = useRef(false);
  const others = sessions.filter((s) => s.id !== selected);
  const pick = (sessionId: string | null) => {
    picked.current = true;
    setOpen(false);
    onPick(sessionId);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton icon={SquareSplitHorizontal} label="Split pane" aria-haspopup="menu" disabled={selected === null} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={4}
          role="menu"
          aria-label="Show in split pane"
          onKeyDown={walkMenuItems}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
          }}
          onCloseAutoFocus={(e) => {
            if (picked.current) e.preventDefault();
            picked.current = false;
          }}
          className={MENU}
        >
          {others.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitem"
              aria-current={s.id === split ? "true" : undefined}
              className={`${MENU_ITEM_PAGE} split-menu__session`}
              title={sessionTitle(s)}
              onClick={() => pick(s.id)}
            >
              {sessionLabel(s)}
            </button>
          ))}
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => pick(null)}>
            New terminal
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
