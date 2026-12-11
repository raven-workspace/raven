import { MagnifyingGlass } from "@phosphor-icons/react";
import { useMatch, useNavigate } from "react-router";
import { cx } from "../../../lib/cx";
import { hostLabel, shortHostLabel, shortHostName } from "../../../lib/hostName";
import type { Host } from "../../../types/host";
import { hasNativeTitleBar } from "../../../lib/platform";
import { ariaKeys, SHORTCUTS } from "../../../lib/shortcuts";
import { Button, Kbd, KeyText } from "../../../ui/index";
import { ChipPicker } from "../../arsenal/ChipPicker/ChipPicker";
import { useEngagement, useEngagements } from "../../engagements/queries";
import { sectionPath } from "../../engagements/sections/sections";
import { useHosts } from "../../hosts/queries";
import { PALETTE_PLACEHOLDER, usePaletteStore } from "../../palette/usePaletteStore";
import { useTargetStore } from "../useTargetStore";
import "./ChromeBar.scss";

/**
 * The Engagement picker: the engagement in view; picking another opens it. Its name is cut with an ellipsis past 14rem,
 * so its tooltip gives the full name, as the Target button's does; with no engagement open it says what the button does
 * (design §6.5, §2.6).
 */
function EngagementPicker({ engagementId }: { engagementId: string }) {
  const navigate = useNavigate();
  const engagement = useEngagement(engagementId).data;
  const engagements = useEngagements().data ?? [];
  const options = engagements
    .filter((e) => e.status === "active" || e.id === engagementId)
    .map((e) => ({ id: e.id, name: e.name }));
  return (
    <ChipPicker
      prefix="Engagement"
      {...(engagement ? { shown: engagement.name } : {})}
      label={engagement ? `Engagement: ${engagement.name}` : "Engagement"}
      listLabel="Engagements"
      title={engagement ? engagement.name : "Switch engagement"}
      align="start"
      options={options}
      value={engagementId}
      onPick={(id) => id && void navigate(`/e/${id}`)}
    />
  );
}

/**
 * A host's row in the Target list (design §6.5): its full name, split so the short name stays whole and the rest of the
 * FQDN is what truncates, the full name as the tooltip, and its IP.
 */
function hostOption(h: Host) {
  const short = shortHostName(h.name);
  const tail = h.name.startsWith(short) ? h.name.slice(short.length) : "";
  return {
    id: h.id,
    name: tail ? short : h.name,
    ...(tail ? { tail } : {}),
    ...(h.name ? { tooltip: h.name } : {}),
    ...(h.ip ? { detail: h.ip } : {}),
  };
}

/**
 * The Target picker: the host in view, kept on pages with no host. The button names it by its short name, as the
 * Explorer does, cut with an ellipsis past 12rem, and its tooltip gives the full name (design §6.5, §2.6); the list
 * gives each host's full name, with its IP, and checks the current Target. Picking a host makes it Target (so the
 * Explorer selects it) and opens its page, even when it already is Target and a page with no host is in view.
 */
function TargetPicker({ engagementId }: { engagementId: string }) {
  const navigate = useNavigate();
  const hosts = useHosts(engagementId).data ?? [];
  const targetId = useTargetStore((s) => s.byEngagement[engagementId] ?? null);
  const target = hosts.find((h) => h.id === targetId);
  const shown = target ? shortHostLabel(target) : null;
  return (
    <ChipPicker
      prefix="Target"
      {...(shown ? { shown } : {})}
      label={shown ? `Target: ${shown}` : "Target"}
      listLabel="Hosts"
      title={target ? hostLabel(target) : "Pick the target host"}
      className="chrome-bar__target"
      align="start"
      fit
      options={hosts.map(hostOption)}
      value={target?.id ?? null}
      repick
      onPick={(id) => {
        if (!id) return;
        useTargetStore.getState().pick(engagementId, id);
        void navigate(`/e/${engagementId}/h/${id}`);
      }}
    />
  );
}

/**
 * The chrome bar (design §1.3): the window's 38px title bar. macOS draws its window controls over the first track,
 * which stays empty; on Linux the desktop's own title bar sits above, so there is no controls track. Empty space is the
 * drag region (`data-tauri-drag-region` on each empty box); the controls opt out by being controls. Outside an
 * engagement only search shows (the Dashboard has no pickers and no report to build).
 */
export function ChromeBar() {
  const navigate = useNavigate();
  const engagementId = useMatch("/e/:id/*")?.params.id;
  const native = hasNativeTitleBar();
  return (
    <header data-tauri-drag-region className={cx("chrome-bar", native && "chrome-bar--below-native")}>
      {!native && <div data-tauri-drag-region className="chrome-bar__controls" />}
      <div data-tauri-drag-region className="chrome-bar__pickers">
        {engagementId && (
          <>
            <EngagementPicker engagementId={engagementId} />
            <TargetPicker engagementId={engagementId} />
          </>
        )}
      </div>
      {/* A click or ⌘K turns the field into the palette, which drops from it (design §1.3, §6.3). */}
      <button
        type="button"
        data-palette-anchor=""
        className="chrome-bar__search"
        aria-keyshortcuts={ariaKeys(SHORTCUTS.search)}
        onClick={() => usePaletteStore.getState().open()}
      >
        <MagnifyingGlass size={16} aria-hidden className="chrome-bar__search-icon" />
        <span className="chrome-bar__search-text">{PALETTE_PLACEHOLDER}</span>
        <Kbd variant="inline" aria-hidden="true"><KeyText keys={SHORTCUTS.search} /></Kbd>
      </button>
      <div data-tauri-drag-region className="chrome-bar__actions">
        {engagementId && (
          <Button variant="primary" size="md" onClick={() => void navigate(sectionPath(engagementId, "report"))}>
            Build report
          </Button>
        )}
      </div>
    </header>
  );
}
