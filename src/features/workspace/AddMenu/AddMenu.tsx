import { ListBullets, ListMagnifyingGlass, NotePencil, Plus, type Icon } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { addMenuHost } from "../../../engines/explorer/index";
import { newFindingRoute } from "../../../engines/tabs/index";
import { ariaKeys, matches, SHORTCUTS, type Keys } from "../../../lib/shortcuts";
import { IconButton, Kbd, KeyText } from "../../../ui/index";
import { MENU, MENU_ITEM, walkMenuItems } from "../../../ui/menu";
import { HostGlyph } from "../../hosts/HostGlyph/HostGlyph";
import { useOpenView } from "../useDrawerTabs";
import { useExplorerStore } from "../useExplorerStore";
import { useTargetStore } from "../useTargetStore";
import "./AddMenu.scss";

/** The Log entry item's key: L, the same everywhere (design §3.1). */
const LOG_ENTRY_KEY = "L";

/** A tree icon, in --muted. */
function ItemIcon({ icon: Glyph }: { icon: Icon }) {
  return <Glyph size={16} aria-hidden className="add-menu__icon" />;
}

/** One item: its icon, its label, then its key (if it has one) as an inline key hint. */
function AddItem({ label, glyph, keys, onPick }: { label: string; glyph: ReactNode; keys?: Keys; onPick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-keyshortcuts={keys ? ariaKeys(keys) : undefined}
      className={`${MENU_ITEM} add-menu__item`}
      onClick={onPick}
    >
      {glyph}
      <span className="add-menu__label">{label}</span>
      {keys ? (
        <Kbd variant="inline">
          <KeyText keys={keys} />
        </Kbd>
      ) : (
        <span />
      )}
    </button>
  );
}

/**
 * The Explorer header's Plus and its Add menu (design §1.4, §3.5 question 17): Host (⌘N), Note, Finding and Log entry
 * (L), with the tree's icons. A new note, finding or log entry goes on the Target host, or on the engagement while the
 * engagement row is selected (`selected`, the Explorer's selection key). The menu opens below the Plus, right edges
 * aligned; ↑↓ walk it, Enter picks, and Esc only closes it, giving focus back to the Plus. While it has focus its own
 * keys pick (⌘N Host, L Log entry), and the app's other one-key shortcuts don't fire under it.
 */
export function AddMenu({ engagementId, selected }: { engagementId: string; selected: string | null }) {
  const navigate = useNavigate();
  const { showNotes, showLogEntry } = useOpenView();
  const [open, setOpen] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  // A pick opens a page or the Add host dialog, which places focus itself: the menu mustn't put it back on the Plus.
  const picked = useRef(false);

  const host = () => addMenuHost(selected, useTargetStore.getState().byEngagement[engagementId] ?? null);
  const pick = (action: () => void) => {
    picked.current = true;
    setOpen(false);
    action();
  };
  const addHost = () =>
    pick(() => {
      // Focus goes back to the Plus first, so closing the dialog gives it back there (WorkspaceShell).
      plus.current?.focus();
      useExplorerStore.getState().setAddingHost(true);
    });
  const addNote = () => pick(() => showNotes(host()));
  const addFinding = () => pick(() => void navigate(newFindingRoute(engagementId, host())));
  const addLogEntry = () => pick(() => showLogEntry(host()));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (matches(SHORTCUTS.addHost, e.nativeEvent)) {
      e.preventDefault();
      e.stopPropagation();
      addHost();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.toUpperCase() === LOG_ENTRY_KEY) {
      e.preventDefault();
      e.stopPropagation();
      addLogEntry();
      return;
    }
    walkMenuItems(e);
    // A typed character is the menu's while it has focus: the app's one-key shortcuts (N, A, the section numbers)
    // don't fire under it, as in the Explorer's tree.
    if (e.key.length === 1) e.stopPropagation();
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild ref={plus}>
        <IconButton icon={Plus} label="Add" aria-haspopup="menu" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={4}
          role="menu"
          aria-label="Add"
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
          }}
          onCloseAutoFocus={(e) => {
            if (picked.current) e.preventDefault();
            picked.current = false;
          }}
          className={`${MENU} add-menu`}
        >
          <AddItem
            label="Host"
            glyph={
              <span aria-hidden className="add-menu__glyph">
                <HostGlyph column="information-gathering" />
              </span>
            }
            keys={SHORTCUTS.addHost}
            onPick={addHost}
          />
          <AddItem label="Note" glyph={<ItemIcon icon={NotePencil} />} onPick={addNote} />
          <AddItem label="Finding" glyph={<ItemIcon icon={ListMagnifyingGlass} />} onPick={addFinding} />
          <AddItem label="Log entry" glyph={<ItemIcon icon={ListBullets} />} keys={LOG_ENTRY_KEY} onPick={addLogEntry} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
