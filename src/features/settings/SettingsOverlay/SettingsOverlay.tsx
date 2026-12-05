import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useKeydown } from "../../../lib/keys";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { Dialog, SETTINGS_COLUMN } from "../../../ui/index";
import { useVaultMarkLocked } from "../../vault/VaultGate/VaultGate";
import { SettingsPanels } from "../SettingsPage/SettingsPage";
import { SETTINGS_SECTIONS, sectionPanelId, useSettingsOverlay, type SettingsSection } from "../settingsOverlay";
import "./SettingsOverlay.scss";

/**
 * Settings over the window (design §6.1): the workspace underneath keeps its state, terminal sessions included. The Gear,
 * ⌘, and every link into Settings open it; Esc, ⌘, again, the X or a click on the backdrop close it, and focus goes
 * back to what opened it. The section nav lists one row per panel and follows the panel in view. `engagementId` is the
 * open engagement's, for the settings that are its own; none at home.
 */
export function SettingsOverlay({ engagementId }: { engagementId?: string | undefined }) {
  const openAt = useSettingsOverlay((s) => s.openAt);
  const markLocked = useVaultMarkLocked();
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => useSettingsOverlay.getState().host(), []);

  // ⌘, again closes it, unless a dialog opened over it (a restore's confirm, the licences) has focus.
  useKeydown((e) => {
    if (!openAt || e.defaultPrevented || !matches(SHORTCUTS.settings, e)) return;
    const top = document.activeElement?.closest('[role="dialog"]');
    if (!top || !bodyRef.current || !top.contains(bodyRef.current)) return;
    e.preventDefault();
    useSettingsOverlay.getState().close();
  });

  return (
    <Dialog
      open={openAt !== null}
      onOpenChange={(open) => !open && useSettingsOverlay.getState().close()}
      size="window"
      title="Settings"
      closeLabel="Close settings"
      onCloseAutoFocus={(e) => {
        // Radix returns focus to what had it when Settings opened; a clicked button that never took focus (WebKit
        // doesn't focus buttons on click) is named by the opener instead.
        const opener = useSettingsOverlay.getState().opener;
        if (opener?.isConnected) {
          e.preventDefault();
          opener.focus();
        }
      }}
    >
      {openAt && (
        <div ref={bodyRef} className="settings-overlay">
          <SettingsBody start={openAt} engagementId={engagementId} onRestored={() => markLocked?.()} />
        </div>
      )}
    </Dialog>
  );
}

/**
 * A panel's top, measured from the line a panel at the top sits on: the column's top padding (its stylesheet's) under
 * the scroll's top edge.
 */
function panelOffset(panel: HTMLElement, scroller: HTMLElement, column: HTMLElement | null): number {
  const padding = column ? parseFloat(getComputedStyle(column).paddingTop) || 0 : 0;
  return panel.getBoundingClientRect().top - scroller.getBoundingClientRect().top - padding;
}

/** Scrolls `section`'s panel to the top, as far as the scroll goes, and returns where it ended up (`panelOffset`). */
function scrollToTop(section: SettingsSection, scroller: HTMLElement | null, column: HTMLElement | null): number | null {
  const panel = document.getElementById(sectionPanelId(section));
  if (!scroller || !panel) return null;
  scroller.scrollTop += panelOffset(panel, scroller, column);
  return panelOffset(panel, scroller, column);
}

function SettingsBody({
  start,
  engagementId,
  onRestored,
}: {
  start: SettingsSection;
  engagementId: string | undefined;
  onRestored: () => void;
}) {
  const [current, setCurrent] = useState<SettingsSection>(start);
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  // The section a click (or opening at a section) brought to the top. It stays current, and stays at the top while the
  // panels above it load, until anything else scrolls the panels: the last panels are too short to reach the top, so
  // the scroll position alone would name the one under them.
  const held = useRef<SettingsSection | null>(start);
  // Where the held panel sat under the scroll's top edge when it was brought there. A scroll that moves it (the wheel,
  // focus moving into a panel, Page Down) lets the nav follow the scroll again, as VS Code's Settings contents do; one
  // that leaves it in place (scroll anchoring while the panels above load) doesn't.
  const heldAt = useRef<number | null>(null);

  const offsetOf = (panel: HTMLElement) => panelOffset(panel, scrollRef.current!, columnRef.current);

  const bringToTop = (section: SettingsSection) => {
    heldAt.current = scrollToTop(section, scrollRef.current, columnRef.current);
  };

  const goTo = (section: SettingsSection) => {
    held.current = section;
    setCurrent(section);
    bringToTop(section);
  };

  useLayoutEffect(() => {
    const column = columnRef.current;
    if (!column || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (held.current) heldAt.current = scrollToTop(held.current, scrollRef.current, column);
    });
    observer.observe(column);
    return () => observer.disconnect();
  }, []);

  const release = () => {
    held.current = null;
    heldAt.current = null;
  };

  const track = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (held.current) {
      const panel = document.getElementById(sectionPanelId(held.current));
      if (panel && heldAt.current !== null && Math.abs(offsetOf(panel) - heldAt.current) <= 1) return;
      release();
    }
    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    let inView: SettingsSection = SETTINGS_SECTIONS[0].id;
    for (const { id } of SETTINGS_SECTIONS) {
      const panel = document.getElementById(sectionPanelId(id));
      if (panel && (atBottom || offsetOf(panel) <= 1)) inView = id;
    }
    setCurrent(inView);
  };

  return (
    <>
      <nav aria-label="Settings sections" className="settings-overlay__nav">
        {SETTINGS_SECTIONS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-current={current === id ? "location" : undefined}
            className="settings-overlay__nav-item"
            onClick={() => goTo(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      <div
        ref={scrollRef}
        data-testid="settings-root"
        className="settings-overlay__scroll"
        onScroll={track}
        onWheel={release}
        onTouchMove={release}
        onPointerDown={release}
        onKeyDown={release}
      >
        <div ref={columnRef} className="settings-overlay__column" style={{ maxWidth: SETTINGS_COLUMN.max }}>
          <SettingsPanels engagementId={engagementId} onRestored={onRestored} />
        </div>
      </div>
    </>
  );
}
