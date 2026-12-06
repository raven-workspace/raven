import {
  BookOpenText,
  Gear,
  Kanban,
  Key,
  ListBullets,
  ListChecks,
  ListMagnifyingGlass,
  NotePencil,
  Package,
  ShareNetwork,
  Stack,
  TerminalWindow,
  TreeView,
  type Icon,
} from "@phosphor-icons/react";
import { Link, useNavigate } from "react-router";
import { RAIL_SECTIONS, railViewOf, type RailSection, type RailView } from "../../../engines/rail";
import { pageOf } from "../../../engines/tabs";
import { isDialogOpen, useKeydown } from "../../../lib/keys";
import { ariaKeys, matches, SHORTCUTS, type Keys } from "../../../lib/shortcuts";
import { IconButton, RavenMark, TitleBarShortcuts, type Hint } from "../../../ui/index";
import { TabMarker } from "../../../ui/TabMarker";
import { SECTIONS, sectionPath } from "../../engagements/sections/sections";
import { useOpenSettings } from "../../settings/settingsOverlay";
import { useTerminalPanelStore } from "../../terminal/useTerminalPanelStore";
import { useVaultLock, useVaultLockAndClear } from "../../vault/VaultGate/VaultGate";
import { LockButton } from "../LockButton/LockButton";
import { useOpenView } from "../useDrawerTabs";
import { useExplorerStore } from "../useExplorerStore";
import { useRoute } from "../useRoute";
import "./Rail.scss";

const SECTION_ICONS: Record<RailSection, Icon> = {
  board: Kanban,
  log: ListBullets,
  credentials: Key,
  findings: ListMagnifyingGlass,
  network: ShareNetwork,
  checklist: ListChecks,
};

/**
 * The keys listed under the rail's Shortcuts button after the page's own and the surfaces' (design §6.6), in the
 * artboard's order: the views, then the app's. The terminal panel's keys are its own Terminal group (TerminalPanel).
 * L is listed here too, for the pages whose own group doesn't list it; the host page's This host does.
 */
/** Everywhere's second column starts here (§6.6: column 3 ends at ⌘W close tab, column 4 starts at ⌘K search). */
const SEARCH: Hint = { keys: SHORTCUTS.search, label: "search", priority: 1 };

const EVERYWHERE: Hint[] = [
  { keys: "1–6", label: "sections", priority: 1 },
  { keys: "7", label: "Report", priority: 1 },
  { keys: SHORTCUTS.toggleSidebar, label: "Explorer", priority: 1 },
  { keys: "A", label: "Arsenal", priority: 1 },
  { keys: "P", label: "Payloads", priority: 1 },
  { keys: "M", label: "Manual", priority: 1 },
  { keys: "N", label: "Field notes", priority: 1 },
  { keys: "L", label: "log entry", priority: 1 },
  { keys: SHORTCUTS.closeTab, label: "close tab", priority: 1 },
  SEARCH,
  { keys: SHORTCUTS.addHost, label: "add host", priority: 1 },
  { keys: SHORTCUTS.copyLhost, label: "copy LHOST", priority: 1 },
  { keys: SHORTCUTS.lock, label: "lock", priority: 1 },
  { keys: SHORTCUTS.lockAndClear, label: "lock and clear", priority: 1 },
  { keys: SHORTCUTS.settings, label: "settings", priority: 1 },
  { keys: "?", label: "shortcuts", priority: 1 },
];

/**
 * The same list on the Engagements view (design §4.1), where every view is disabled: only the keys that work there, as
 * VS Code's keybindings follow their context. ⌘N is New engagement here (§4.8); inside an engagement it adds a host.
 */
const AT_HOME: Hint[] = [
  { keys: SHORTCUTS.newEngagement, label: "new engagement", priority: 1 },
  { keys: SHORTCUTS.search, label: "search", priority: 1 },
  { keys: SHORTCUTS.lock, label: "lock", priority: 1 },
  { keys: SHORTCUTS.lockAndClear, label: "lock and clear", priority: 1 },
  { keys: SHORTCUTS.settings, label: "settings", priority: 1 },
];

/** What the current-view bar follows: the slot marked current. */
const FOLLOW_CURRENT = { selected: '[data-rail-slot][data-current="true"]', items: "[data-rail-slot]", attributes: ["data-current"] };

/** One view's 56 × 36 slot with its 28 × 28 button centred; the current one carries the bar (drawn by the marker). */
function Slot({ view, current, icon, label, keys, onClick, expanded, needsEngagement }: {
  view: RailView | "terminals";
  current: RailView | null;
  icon: Icon;
  label: string;
  keys: Keys;
  onClick: () => void;
  expanded?: boolean;
  /**
   * At home (design §4.1) an engagement item is disabled: `--line-strong`, no hover, and its tooltip says why. It stays
   * focusable (aria-disabled, not disabled) so the tooltip still opens on hover and on keyboard focus.
   */
  needsEngagement?: boolean;
}) {
  const here = view === current;
  if (needsEngagement) {
    return (
      <div data-rail-slot={view} className="rail__slot">
        <IconButton icon={icon} label={`${label}: open an engagement first`} tooltipSide="right" aria-disabled="true" />
      </div>
    );
  }
  return (
    <div data-rail-slot={view} data-current={here} className="rail__slot">
      <IconButton
        icon={icon}
        label={label}
        shortcut={keys}
        tooltipSide="right"
        aria-keyshortcuts={ariaKeys(keys)}
        aria-current={here ? "page" : undefined}
        aria-expanded={expanded}
        onClick={onClick}
      />
    </div>
  );
}

/**
 * The rail (design §1.2): the mark, the views (Explorer, Terminals, the six sections in Raven's order so 1–6 count
 * down it, then Field notes, Arsenal, Payloads and Manual), and the app group at the foot. The current view's 2 × 20
 * accent bar follows the route and glides between slots (TabMarker; it jumps under reduced motion). Each button does
 * what its key does: the sections navigate, A, M, P and N open or focus their tab, and Explorer toggles the Explorer
 * as ⌘B does. Terminals shows and hides the terminal panel, as ^` does.
 *
 * With no engagement open (the Engagements view, design §4.1) there is no current-view bar, and every view is disabled,
 * Arsenal, Payloads and Manual included (owner, 2026-12-02: there is nothing for them to show, which overrides the
 * artboard's live Payloads); only the mark and the app group stay live.
 */
export function Rail({ engagementId }: { engagementId?: string }) {
  const navigate = useNavigate();
  const route = useRoute();
  const home = !engagementId;
  const current = engagementId ? railViewOf(pageOf(engagementId, route)) : null;
  const explorerOpen = useExplorerStore((s) => s.open);
  const terminalShown = useTerminalPanelStore((s) => s.shown);
  const { openReference, openNotes } = useOpenView();
  const lock = useVaultLock();
  const lockAndClear = useVaultLockAndClear();
  const openSettings = useOpenSettings();

  // ⌘, opens Settings. A chord, so `isFreeKey` doesn't apply; a dialog, or the report editor's own ⌘, (subscript),
  // still wins.
  useKeydown((e) => {
    if (!matches(SHORTCUTS.settings, e) || e.defaultPrevented || isDialogOpen()) return;
    e.preventDefault();
    openSettings();
  });

  const sectionLabel = (id: RailSection) => SECTIONS.find((s) => s.id === id)!.label;

  return (
    <nav aria-label="Workspace" data-shortcuts-boundary className="rail">
      <Link to="/" aria-label="Raven home" className="rail__mark">
        <RavenMark />
      </Link>
      <div className="rail__views">
        {!home && <TabMarker className="rail__marker" follow={FOLLOW_CURRENT} />}
        <Slot
          view="explorer"
          current={current}
          icon={TreeView}
          label="Explorer"
          keys={SHORTCUTS.toggleSidebar}
          expanded={explorerOpen}
          needsEngagement={home}
          onClick={() => useExplorerStore.getState().toggle()}
        />
        <Slot
          view="terminals"
          current={current}
          icon={TerminalWindow}
          label="Terminals"
          keys={SHORTCUTS.toggleTerminal}
          expanded={terminalShown}
          needsEngagement={home}
          onClick={() => {
            const panel = useTerminalPanelStore.getState();
            if (panel.shown) panel.hide();
            else panel.show();
          }}
        />
        <div aria-hidden="true" className="rail__dots">
          <span className="rail__dot" />
          <span className="rail__dot" />
          <span className="rail__dot" />
        </div>
        {RAIL_SECTIONS.map((id, i) => (
          <Slot
            key={id}
            view={id}
            current={current}
            icon={SECTION_ICONS[id]}
            label={sectionLabel(id)}
            keys={String(i + 1)}
            needsEngagement={home}
            onClick={() => engagementId && void navigate(sectionPath(engagementId, id))}
          />
        ))}
        <Slot view="notes" current={current} icon={NotePencil} label="Field notes" keys="N" needsEngagement={home} onClick={openNotes} />
        <Slot view="arsenal" current={current} icon={Stack} label="Arsenal" keys="A" needsEngagement={home} onClick={() => openReference("arsenal")} />
        <Slot view="payloads" current={current} icon={Package} label="Payloads" keys="P" needsEngagement={home} onClick={() => openReference("payloads")} />
        <Slot view="manual" current={current} icon={BookOpenText} label="Manual" keys="M" needsEngagement={home} onClick={() => openReference("manual")} />
      </div>
      <div className="rail__app">
        <TitleBarShortcuts everywhere={home ? AT_HOME : EVERYWHERE} continueAt={home ? undefined : SEARCH} place="rail" />
        <LockButton onLock={() => lock?.()} onLockAndClear={() => lockAndClear?.()} />
        <IconButton
          icon={Gear}
          label="Settings"
          shortcut={SHORTCUTS.settings}
          tooltipSide="right"
          aria-keyshortcuts={ariaKeys(SHORTCUTS.settings)}
          onClick={(e) => openSettings(undefined, e.currentTarget)}
        />
      </div>
    </nav>
  );
}
