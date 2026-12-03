import type { MouseEvent } from "react";
import { useNavigate } from "react-router";
import { create } from "zustand";

/** The Settings sections, in the overlay's nav order (design §6.1). */
export const SETTINGS_SECTIONS = [
  { id: "attacker", label: "Attacker" },
  { id: "security", label: "Security" },
  { id: "backups", label: "Backups" },
  { id: "cve", label: "CVE lookup" },
  { id: "report", label: "Report details" },
  { id: "field-manual", label: "Field Manual" },
  { id: "about", label: "About" },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

/** The id of a section's panel: `#field-manual` is the Manual's link into Settings, so its panel keeps that id. */
export const sectionPanelId = (section: SettingsSection) => (section === "field-manual" ? "field-manual" : `settings-${section}`);

/** The section a `/settings#…` hash names, or null. */
export function sectionOfHash(hash: string): SettingsSection | null {
  const id = hash.replace(/^#/, "");
  return SETTINGS_SECTIONS.find((s) => s.id === id || sectionPanelId(s.id) === id)?.id ?? null;
}

interface SettingsOverlayState {
  /** The section Settings opened on, or null while it is closed. */
  openAt: SettingsSection | null;
  /** What opened it, which takes focus back when it closes. */
  opener: HTMLElement | null;
  /** How many overlays are mounted: the workspace shell mounts one, the engagement shell none. */
  hosts: number;
  /** Opens Settings at `section`; `opener` defaults to whatever has focus. */
  open: (section?: SettingsSection, opener?: HTMLElement | null) => void;
  close: () => void;
  host: () => () => void;
}

/** Whether the Settings overlay is open over the workspace window, and the section it opened on (design §6.1). */
export const useSettingsOverlay = create<SettingsOverlayState>()((set) => ({
  openAt: null,
  opener: null,
  hosts: 0,
  open: (section = "attacker", opener) =>
    set({ openAt: section, opener: opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null) }),
  close: () => set({ openAt: null }),
  host: () => {
    set((s) => ({ hosts: s.hosts + 1 }));
    return () => set((s) => ({ hosts: s.hosts - 1, openAt: s.hosts > 1 ? s.openAt : null }));
  },
}));

const overlayMounted = () => useSettingsOverlay.getState().hosts > 0;

/**
 * Opens Settings at `section`: over the window where the overlay is mounted (the workspace shell), which keeps its
 * state underneath (design §6.1), or as the /settings page in the engagement shell.
 */
export function useOpenSettings(): (section?: SettingsSection, opener?: HTMLElement | null) => void {
  const navigate = useNavigate();
  return (section, opener) => {
    if (overlayMounted()) useSettingsOverlay.getState().open(section, opener);
    else void navigate(section ? `/settings#${sectionPanelId(section)}` : "/settings");
  };
}

/** A link into Settings: its `to` for the engagement shell, and a click that opens the overlay where it is mounted. */
export function useSettingsLink(section?: SettingsSection): { to: string; onClick: (e: MouseEvent) => void } {
  const open = useOpenSettings();
  return {
    to: section ? `/settings#${sectionPanelId(section)}` : "/settings",
    onClick: (e) => {
      if (!overlayMounted()) return;
      e.preventDefault();
      open(section, e.currentTarget instanceof HTMLElement ? e.currentTarget : null);
    },
  };
}
