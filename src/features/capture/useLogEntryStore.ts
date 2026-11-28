import { create } from "zustand";
import type { Host } from "../../types/host";
import type { FlagKind, LogKind } from "../../types/log";
import { releaseImage, type PastedImage } from "./imagePaste";

/**
 * What the owner has put into the log entry form (the log entry tab, or the sheet in the engagement shell). `null` on an override means "use the
 * suggestion": the kind, hosts, ran-on and flag kind follow the paste until the user picks one.
 */
export interface LogEntryDraft {
  text: string;
  caption: string;
  image: PastedImage | null;
  kind: LogKind | null;
  title: string;
  titleEdited: boolean;
  hostIds: string[] | null;
  /** Hosts a failed save already created; a retry reuses them. */
  created: Host[];
  ranOn: string | null;
  observations: string;
  returnedNothing: boolean;
  private: boolean;
  flagKind: FlagKind | null;
  /** The owner chose to keep a pasted `user:pass` as a note only: no credentials are added. */
  asNote: boolean;
}

export const EMPTY_DRAFT: LogEntryDraft = {
  text: "",
  caption: "",
  image: null,
  kind: null,
  title: "",
  titleEdited: false,
  hostIds: null,
  created: [],
  ranOn: null,
  observations: "",
  returnedNothing: false,
  private: false,
  flagKind: null,
  asNote: false,
};

interface LogEntryState {
  /** The engagement shell's sheet is showing. Never set while `openTab` is, as the workspace shell has no sheet. */
  open: boolean;
  /**
   * Opens the log entry tab in place of the sheet: the workspace shell sets it while it is mounted (useDrawerTabs), so
   * L and the Explorer's Plus open the tab there.
   */
  openTab: ((engagementId: string) => void) | null;
  engagementId: string | null;
  /** Host linked to start: the host view's in the engagement shell, Target in the workspace shell. */
  hostId: string | null;
  /** The route in view when the log entry tab opened: Save goes back to its tab (workspace shell). */
  returnRoute: string | null;
  /** Element focused when `L` was pressed; it gets focus back on close. */
  returnFocus: HTMLElement | null;
  /** Unsaved drafts, per engagement. */
  drafts: Record<string, LogEntryDraft>;
  /** Shown in the form after a partial save. */
  notice: string | null;
  /** L or the Explorer's Plus: the log entry tab where the workspace shell set `openTab`, else the sheet. */
  openLogEntry: (o: { engagementId: string; hostId?: string | null }) => void;
  setOpenTab: (openTab: ((engagementId: string) => void) | null) => void;
  /**
   * The log entry tab is opening or already in view: `hostId` (Target) is linked to start, and `returnRoute`, when
   * given, is where Save goes back to.
   */
  startTab: (o: { hostId: string | null; returnRoute?: string }) => void;
  close: () => void;
  update: (engagementId: string, patch: Partial<LogEntryDraft>) => void;
  discard: (engagementId: string) => void;
  setNotice: (notice: string | null) => void;
  reset: () => void;
}

// `openTab` belongs to the mounted shell, not the vault session, so `reset` leaves it.
const initial = { open: false, engagementId: null, hostId: null, returnRoute: null, returnFocus: null, drafts: {}, notice: null };

export const useLogEntryStore = create<LogEntryState>()((set, get) => ({
  ...initial,
  openTab: null,
  openLogEntry: ({ engagementId, hostId = null }) => {
    const active = document.activeElement;
    const { openTab } = get();
    set({
      open: openTab === null,
      engagementId,
      hostId,
      notice: null,
      returnFocus: active instanceof HTMLElement && active !== document.body ? active : null,
    });
    openTab?.(engagementId);
  },
  setOpenTab: (openTab) => set({ openTab }),
  startTab: ({ hostId, returnRoute }) => set(returnRoute === undefined ? { hostId } : { hostId, returnRoute }),
  close: () => set({ open: false, notice: null }),
  update: (engagementId, patch) =>
    set((s) => {
      const prev = s.drafts[engagementId] ?? EMPTY_DRAFT;
      // New text is a new paste: "keep as note" was a choice about the old one.
      const next = patch.text !== undefined && patch.text !== prev.text && patch.asNote === undefined ? { ...patch, asNote: false } : patch;
      return { drafts: { ...s.drafts, [engagementId]: { ...prev, ...next } } };
    }),
  discard: (engagementId) => {
    const { drafts } = get();
    releaseImage(drafts[engagementId]?.image);
    const rest = { ...drafts };
    delete rest[engagementId];
    set({ drafts: rest });
  },
  setNotice: (notice) => set({ notice }),
  reset: () => {
    Object.values(get().drafts).forEach((d) => releaseImage(d.image));
    set(initial);
  },
}));
