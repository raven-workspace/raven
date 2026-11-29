import { create } from "zustand";
import { clampPanelHeight, PANEL_HEIGHT, selectedAfterClose } from "../../engines/terminal/panel";
import { api } from "../../lib/api";
import { RavenError } from "../../types/errors";
import type { SessionInfo } from "../../types/terminal";

export const PANEL_SHOWN_KEY = "raven.terminal.shown";
export const PANEL_HEIGHT_KEY = "raven.terminal.height";
/** The panel's section: `hide` reads from it whether focus was inside. */
export const TERMINAL_PANEL_ID = "terminal-panel";

/** The size a session is spawned at. The pane fits it to its own size as soon as it attaches. */
const SPAWN_SIZE = { cols: 80, rows: 24 } as const;

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage refused: the value still holds for this run.
  }
}

/** One engagement's terminal tabs. */
export interface EngagementSessions {
  /** Its open sessions in tab order, oldest first. */
  sessions: SessionInfo[];
  selected: string | null;
  /** Whether Rust's list has been read for it since the app started or the vault last locked. */
  loaded: boolean;
  /** The last call that failed for it (listing, opening or closing a session), shown in the panel until the next. */
  error: string | null;
}

const EMPTY: EngagementSessions = { sessions: [], selected: null, loaded: false, error: null };

interface TerminalPanelState {
  /** Whether the panel shows. ^` or the rail's Terminals item toggles it; it remembers across runs. */
  shown: boolean;
  /** The panel's height in px, as its top edge was last dragged (it remembers across runs). */
  height: number;
  /** Whether the panel fills the editor area, the editor's tabs and page hidden under it. */
  maximized: boolean;
  /** Each engagement's sessions, by engagement id: only ids and the session's own labels, in memory. */
  byEngagement: Record<string, EngagementSessions>;
  /** Bumped to ask the panel to focus its pane, once the pane is there. */
  focusRequest: number;
  /**
   * Set by `hide` when focus was inside the panel: the panel gives focus back once it has hidden and the editor is in
   * view again, then clears it.
   */
  returnFocus: boolean;
  show: (focus?: boolean) => void;
  hide: () => void;
  setHeight: (height: number) => void;
  toggleMaximized: () => void;
  /** Ask the panel to focus the selected session's pane. */
  requestFocus: () => void;
  /** Read the engagement's open sessions from Rust, once; later calls wait on the first. */
  load: (engagementId: string) => Promise<void>;
  /** Open a session pinned to `hostId` (the Target) or to the engagement alone, select it and focus it. */
  open: (engagementId: string, hostId: string | null) => Promise<void>;
  select: (engagementId: string, sessionId: string) => void;
  /**
   * End a session and drop its tab; once the last one has gone, the panel hides. A close that fails keeps the tab and
   * shows why, in the panel.
   */
  close: (engagementId: string, sessionId: string) => Promise<void>;
  /** On lock: forget every engagement's tabs (they are read again from Rust, whose sessions run on). */
  reset: () => void;
}

const loading = new Map<string, Promise<void>>();
/** Bumped on reset, so a call still out when the vault locked doesn't put its answer back. */
let generation = 0;
const opening = new Map<string, Promise<void>>();

const message = (raw: unknown) => RavenError.from(raw).message;

/**
 * The terminal panel (design spec §2.3): whether it shows, its height, and each engagement's terminal tabs. Rust owns
 * the sessions themselves (docs/adr/0003); this holds which are open in which engagement, in tab order, and which one
 * the main pane shows. Hiding the panel, switching pages or switching engagements never ends a session: only `close`
 * does.
 */
export const useTerminalPanelStore = create<TerminalPanelState>()((set, get) => {
  const patch = (engagementId: string, change: (s: EngagementSessions) => Partial<EngagementSessions>, gen = generation) => {
    if (gen !== generation) return;
    set((state) => {
      const was = state.byEngagement[engagementId] ?? EMPTY;
      return { byEngagement: { ...state.byEngagement, [engagementId]: { ...was, ...change(was) } } };
    });
  };

  return {
    shown: stored(PANEL_SHOWN_KEY) === "1",
    height: clampPanelHeight(Number(stored(PANEL_HEIGHT_KEY) ?? PANEL_HEIGHT.default)),
    maximized: false,
    byEngagement: {},
    focusRequest: 0,
    returnFocus: false,

    show: (focus = true) => {
      store(PANEL_SHOWN_KEY, "1");
      set((s) => ({ shown: true, focusRequest: focus ? s.focusRequest + 1 : s.focusRequest }));
    },
    // Every way of hiding comes here (^\`, the Hide button, the rail, the last tab closing), so each gives focus back.
    hide: () => {
      if (!get().shown) return;
      store(PANEL_SHOWN_KEY, "0");
      const inside = document.getElementById(TERMINAL_PANEL_ID)?.contains(document.activeElement) ?? false;
      set({ shown: false, maximized: false, returnFocus: inside });
    },
    setHeight: (height) => {
      const next = clampPanelHeight(height);
      store(PANEL_HEIGHT_KEY, String(next));
      set({ height: next });
    },
    toggleMaximized: () => set((s) => ({ maximized: !s.maximized })),
    requestFocus: () => set((s) => ({ focusRequest: s.focusRequest + 1 })),

    load: (engagementId) => {
      if (get().byEngagement[engagementId]?.loaded) return Promise.resolve();
      const running = loading.get(engagementId);
      if (running) return running;
      const gen = generation;
      const run = (async () => {
        try {
          const sessions = await api.terminalList(engagementId);
          patch(engagementId, (was) => {
            // A session opened while the list was out is already in it; one it doesn't know keeps its place at the end.
            const known = new Set(sessions.map((s) => s.id));
            const merged = [...sessions, ...was.sessions.filter((s) => !known.has(s.id))];
            const selected = was.selected && merged.some((s) => s.id === was.selected) ? was.selected : (merged.at(-1)?.id ?? null);
            return { sessions: merged, selected, loaded: true, error: null };
          }, gen);
        } catch (raw) {
          patch(engagementId, () => ({ error: `Couldn't list this engagement's terminals: ${message(raw)}` }), gen);
        } finally {
          loading.delete(engagementId);
        }
      })();
      loading.set(engagementId, run);
      return run;
    },

    open: (engagementId, hostId) => {
      // One at a time per engagement, so a key held down or a double click opens one session, not several.
      const running = opening.get(engagementId);
      if (running) return running;
      const gen = generation;
      const run = (async () => {
        try {
          // The pane attaches on mount and Rust redraws everything, so the spawn's own output can go nowhere.
          const info = await api.terminalSpawn(engagementId, hostId, SPAWN_SIZE.cols, SPAWN_SIZE.rows, () => {});
          patch(engagementId, (was) => ({
            sessions: [...was.sessions.filter((s) => s.id !== info.id), info],
            selected: info.id,
            error: null,
          }), gen);
          if (gen === generation) get().show();
        } catch (raw) {
          patch(engagementId, () => ({ error: `Couldn't open a terminal: ${message(raw)}` }), gen);
        } finally {
          opening.delete(engagementId);
        }
      })();
      opening.set(engagementId, run);
      return run;
    },

    select: (engagementId, sessionId) => patch(engagementId, () => ({ selected: sessionId })),

    close: async (engagementId, sessionId) => {
      const gen = generation;
      try {
        await api.terminalClose(sessionId);
      } catch (raw) {
        // Already gone (its shell exited, or another window closed it): the tab goes all the same.
        if (RavenError.from(raw).code !== "not_found") {
          patch(engagementId, () => ({ error: `Couldn't close the terminal: ${message(raw)}` }), gen);
          return;
        }
      }
      patch(engagementId, (was) => ({
        sessions: was.sessions.filter((s) => s.id !== sessionId),
        selected: selectedAfterClose(was.sessions.map((s) => s.id), was.selected, sessionId),
        error: null,
      }), gen);
      // The vault locked while the close was out: the tabs were forgotten, not closed, so the panel stays as it was.
      if (gen !== generation) return;
      if ((get().byEngagement[engagementId]?.sessions.length ?? 0) === 0) get().hide();
    },

    reset: () => {
      generation += 1;
      loading.clear();
      opening.clear();
      set({ byEngagement: {}, maximized: false });
    },
  };
});

/** One engagement's terminal tabs, empty until they load. */
export const useEngagementSessions = (engagementId: string): EngagementSessions =>
  useTerminalPanelStore((s) => s.byEngagement[engagementId] ?? EMPTY);
