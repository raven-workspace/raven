import { create } from "zustand";
import {
  clampPanelHeight,
  clampSplitWidth,
  activeSession,
  PANEL_HEIGHT,
  panesAfterClose,
  panesAfterSelect,
  sessionForTarget,
  SPLIT_WIDTH,
  type Pane,
} from "../../engines/terminal/panel";
import { sendableText } from "../../engines/terminal/sendText";
import { forgetBracketedPaste } from "./bracketedPaste";
import { sessionEnded } from "../capture/terminalCapture";
import { api } from "../../lib/api";
import { RavenError } from "../../types/errors";
import type { SessionInfo } from "../../types/terminal";
import { useTargetStore } from "../workspace/useTargetStore";

export const PANEL_SHOWN_KEY = "raven.terminal.shown";
export const PANEL_HEIGHT_KEY = "raven.terminal.height";
export const SPLIT_WIDTH_KEY = "raven.terminal.splitWidth";
/** The engagements whose panel is minimized, as a JSON list of ids. */
export const PANEL_MINIMIZED_KEY = "raven.terminal.minimized";
/**
 * The session each engagement's split pane shows, as a JSON object of engagement id to session id (RAV-151): only ids,
 * so a reload or an unlock can open the split pane again while Rust still has the session.
 */
export const SPLIT_SESSIONS_KEY = "raven.terminal.splitSessions";
/** The panel's section: `hide` reads from it whether focus was inside. */
export const TERMINAL_PANEL_ID = "terminal-panel";
/** The split pane: `closeSplit` reads from it whether focus was inside. */
export const SPLIT_PANE_ID = "terminal-split-pane";

/**
 * How long after it opens a session's shell may still be starting: text sent to it in that time waits for the shell's
 * prompt (`SendRequest.waitForShell`).
 */
const STARTING_MS = 10_000;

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
  /** The session the main pane shows: the selected terminal tab's while the main pane is the active one. */
  selected: string | null;
  /**
   * The session the split pane shows, never the main pane's; null while there is no split pane. Remembered per
   * engagement (`SPLIT_SESSIONS_KEY`), so a reload or a lock brings it back while Rust still has the session (RAV-151).
   */
  split: string | null;
  /**
   * The active pane: the one that last had focus or whose session was last selected, which keeps it while focus is
   * elsewhere in the window. Its session's tab is the selected one; ^` focuses it, and Screenshot and Send to terminal
   * act on it (design spec §2.3). The main pane whenever there is no split pane.
   */
  focused: Pane;
  /** Whether Rust's list has been read for it since the app started or the vault last locked. */
  loaded: boolean;
  /** The last call that failed for it (listing, opening or closing a session), shown in the panel until the next. */
  error: string | null;
}

/** Text Send to terminal is typing into a session (design spec §2.2), for the pane that shows it to paste. */
export interface SendRequest {
  engagementId: string;
  sessionId: string;
  /** The text, already made safe to paste (`sendableText`): no Enter, no control characters. */
  text: string;
  /** The session opened moments ago: the pane waits for its shell's prompt before pasting. */
  waitForShell: boolean;
}

/** The engagements whose panel was minimized when the app last ran. Anything unreadable is none. */
function storedMinimized(): Record<string, true> {
  try {
    const ids: unknown = JSON.parse(stored(PANEL_MINIMIZED_KEY) ?? "[]");
    if (!Array.isArray(ids)) return {};
    return Object.fromEntries(ids.filter((id): id is string => typeof id === "string").map((id) => [id, true as const]));
  } catch {
    return {};
  }
}

function persistMinimized(minimized: Record<string, true>) {
  store(PANEL_MINIMIZED_KEY, JSON.stringify(Object.keys(minimized)));
}

/** Each engagement's remembered split pane session. Anything unreadable is none. */
function storedSplits(): Record<string, string> {
  try {
    const splits: unknown = JSON.parse(stored(SPLIT_SESSIONS_KEY) ?? "{}");
    if (typeof splits !== "object" || splits === null || Array.isArray(splits)) return {};
    return Object.fromEntries(Object.entries(splits).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

/** Remember the session the engagement's split pane shows, or, for null, that it has none. */
function rememberSplit(engagementId: string, sessionId: string | null) {
  const splits = storedSplits();
  if ((splits[engagementId] ?? null) === sessionId) return;
  if (sessionId === null) delete splits[engagementId];
  else splits[engagementId] = sessionId;
  store(SPLIT_SESSIONS_KEY, JSON.stringify(splits));
}

const EMPTY: EngagementSessions = { sessions: [], selected: null, split: null, focused: "main", loaded: false, error: null };

interface TerminalPanelState {
  /** Whether the panel shows. ^` or the rail's Terminals item toggles it; it remembers across runs. */
  shown: boolean;
  /** The panel's height in px, as its top edge was last dragged (it remembers across runs). */
  height: number;
  /** The split pane's width in px, as its left edge was last dragged (it remembers across runs). */
  splitWidth: number;
  /** Whether the panel fills the editor area, the editor's tabs and page hidden under it. */
  maximized: boolean;
  /**
   * The engagements whose panel is minimized to its header (design spec §2.3, Minimized): the tabs and actions stay, the
   * panes go, and the editor takes the height. Kept per engagement and across runs. `height` is untouched, so Restore
   * brings back the height the panel had. Maximized wins while it lasts; leaving it goes back to minimized.
   */
  minimized: Record<string, true>;
  /** Each engagement's sessions, by engagement id: only ids and the session's own labels, in memory. */
  byEngagement: Record<string, EngagementSessions>;
  /** Text waiting for its pane to paste it; the panel takes it and clears it. */
  send: SendRequest | null;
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
  /** Set the split pane's width; `room` is the panel's width, so the main pane keeps its 480. */
  setSplitWidth: (width: number, room?: number) => void;
  toggleMaximized: () => void;
  /** Minimize the engagement's panel to its header; from maximized, it leaves full first. Its sessions run on. */
  minimize: (engagementId: string) => void;
  /** Bring the engagement's minimized panel back to the height it had. */
  restore: (engagementId: string) => void;
  /** Ask the panel to focus its focused pane (the main pane, or the split pane if it last had focus). */
  requestFocus: () => void;
  /** Read the engagement's open sessions from Rust, once; later calls wait on the first. */
  load: (engagementId: string) => Promise<void>;
  /** Open a session pinned to `hostId` (the Target) or to the engagement alone, select it and focus it. */
  open: (engagementId: string, hostId: string | null) => Promise<void>;
  /**
   * Select a terminal tab. It never moves a session between panes (owner decision on RAV-138): the split pane's session
   * makes the split pane active, in place; any other goes into the main pane, which becomes active. Focus doesn't move.
   */
  select: (engagementId: string, sessionId: string) => void;
  /**
   * Target changed to `hostId` (RAV-138): select the tab pinned to it that was used most recently, unless the active
   * pane shows a session pinned to the engagement alone or already to it. With none pinned to it, nothing changes (the pane
   * says so), and no session opens. Focus never moves.
   */
  followTarget: (engagementId: string, hostId: string) => void;
  /**
   * Show a session in the split pane and focus it: `sessionId`, one of the open sessions other than the main pane's,
   * or, for null, a new one pinned to `hostId` (the Target), which gets its own tab while the main pane keeps its own.
   */
  split: (engagementId: string, sessionId: string | null, hostId?: string | null) => Promise<void>;
  /** Close the split pane. Its session runs on in its tab; focus inside the split pane moves to the main pane. */
  closeSplit: (engagementId: string) => void;
  /**
   * Send to terminal (design spec §2.2, FR-14): type `text` into the focused pane's session without Enter, then focus
   * that pane. The panel shows first if it is hidden, and with no session open one opens, pinned to `hostId` (the
   * Target). A listing or an open that fails types nothing, and the panel shows why.
   */
  sendToTerminal: (engagementId: string, hostId: string | null, text: string) => Promise<void>;
  /** The pane has taken `request`: it is no longer waiting. */
  sent: (request: SendRequest) => void;
  /** Note which pane focus moved into. */
  setFocused: (engagementId: string, pane: Pane) => void;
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
/** When each session this run opened was opened, by session id. */
const openedAt = new Map<string, number>();
/** When each session was last used (opened, selected or focused), as a count that only rises, by session id. */
const usedAt = new Map<string, number>();
let uses = 0;
const markUsed = (sessionId: string | null) => {
  if (sessionId !== null) usedAt.set(sessionId, ++uses);
};

const message = (raw: unknown) => RavenError.from(raw).message;

/**
 * The terminal panel (design spec §2.3): whether it shows, its height, and each engagement's terminal tabs. Rust owns
 * the sessions themselves (docs/adr/0003); this holds which are open in which engagement, in tab order, which one the
 * main pane shows, which one the split pane shows (if any), and which pane is active. Hiding the panel, switching pages or switching engagements never ends a session: only `close`
 * does.
 */
export const useTerminalPanelStore = create<TerminalPanelState>()((set, get) => {
  const patch = (engagementId: string, change: (s: EngagementSessions) => Partial<EngagementSessions>, gen = generation) => {
    if (gen !== generation) return;
    const before = get().byEngagement[engagementId]?.split ?? null;
    set((state) => {
      const was = state.byEngagement[engagementId] ?? EMPTY;
      return { byEngagement: { ...state.byEngagement, [engagementId]: { ...was, ...change(was) } } };
    });
    // The split pane opened, closed or changed session: remembered, so a reload or an unlock brings it back (RAV-151).
    const now = get().byEngagement[engagementId]?.split ?? null;
    if (now !== before) rememberSplit(engagementId, now);
  };

  /**
   * Open a session pinned to `hostId` and show it in `pane`, focused. One at a time per engagement, so a key held down
   * or a double click opens one session, not several.
   */
  const spawn = (engagementId: string, hostId: string | null, pane: Pane) => {
    const running = opening.get(engagementId);
    if (running) return running;
    const gen = generation;
    const run = (async () => {
      try {
        // The pane attaches on mount and Rust redraws everything, so the spawn's own output can go nowhere.
        const info = await api.terminalSpawn(engagementId, hostId, SPAWN_SIZE.cols, SPAWN_SIZE.rows, () => {});
        openedAt.set(info.id, Date.now());
        markUsed(info.id);
        patch(engagementId, (was) => {
          const sessions = [...was.sessions.filter((s) => s.id !== info.id), info];
          // A split pane needs a main pane beside it: with no tab selected yet, the new session is the main pane's.
          if (pane === "split" && was.selected !== null) return { sessions, split: info.id, focused: "split", error: null };
          return { sessions, selected: info.id, focused: "main", error: null };
        }, gen);
        if (gen === generation) get().show();
      } catch (raw) {
        patch(engagementId, () => ({ error: `Couldn't open a terminal: ${message(raw)}` }), gen);
      } finally {
        opening.delete(engagementId);
      }
    })();
    opening.set(engagementId, run);
    return run;
  };

  return {
    shown: stored(PANEL_SHOWN_KEY) === "1",
    height: clampPanelHeight(Number(stored(PANEL_HEIGHT_KEY) ?? PANEL_HEIGHT.default)),
    splitWidth: clampSplitWidth(Number(stored(SPLIT_WIDTH_KEY) ?? SPLIT_WIDTH.default)),
    maximized: false,
    minimized: storedMinimized(),
    byEngagement: {},
    send: null,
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
    setSplitWidth: (width, room) => {
      const next = clampSplitWidth(width, room);
      store(SPLIT_WIDTH_KEY, String(next));
      set({ splitWidth: next });
    },
    toggleMaximized: () => set((s) => ({ maximized: !s.maximized })),
    minimize: (engagementId) => {
      const minimized: Record<string, true> = { ...get().minimized, [engagementId]: true };
      persistMinimized(minimized);
      set({ minimized, maximized: false });
    },
    restore: (engagementId) => {
      if (!get().minimized[engagementId]) return;
      const minimized = { ...get().minimized };
      delete minimized[engagementId];
      persistMinimized(minimized);
      set({ minimized });
    },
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
            const open = (id: string | null | undefined): id is string => !!id && merged.some((s) => s.id === id);
            // The split pane comes back on the session it showed before the reload or the lock, if it is still open.
            const kept = storedSplits()[engagementId];
            const remembered = open(was.split) ? was.split : open(kept) ? kept : null;
            // Each session comes back in the pane it was in: the main pane passes over the split pane's session.
            const selected = open(was.selected)
              ? was.selected
              : (merged.filter((s) => s.id !== remembered).at(-1)?.id ?? merged.at(-1)?.id ?? null);
            // The main pane shows it (it is the only session left): the split pane stays closed rather than mirror it.
            const split = remembered === selected ? null : remembered;
            return { sessions: merged, selected, split, focused: split === null ? "main" : was.focused, loaded: true, error: null };
          }, gen);
          // A session that has ended is forgotten, so a later reload doesn't look for it again.
          if (gen === generation) rememberSplit(engagementId, get().byEngagement[engagementId]?.split ?? null);
        } catch (raw) {
          patch(engagementId, () => ({ error: `Couldn't list this engagement's terminals: ${message(raw)}` }), gen);
        } finally {
          loading.delete(engagementId);
        }
      })();
      loading.set(engagementId, run);
      return run;
    },

    open: (engagementId, hostId) => spawn(engagementId, hostId, "main"),

    select: (engagementId, sessionId) => {
      markUsed(sessionId);
      patch(engagementId, (was) => panesAfterSelect(was, sessionId));
    },

    followTarget: (engagementId, hostId) => {
      const was = get().byEngagement[engagementId];
      if (!was) return;
      const next = sessionForTarget(was.sessions, activeSession(was), hostId, (id) => usedAt.get(id) ?? 0);
      // Target's session in the split pane makes the split pane active, in place, so ^` and Send to terminal act on it.
      if (next !== null) get().select(engagementId, next);
    },

    split: async (engagementId, sessionId, hostId = null) => {
      if (sessionId === null) return spawn(engagementId, hostId, "split");
      patch(engagementId, (was) =>
        sessionId === was.selected || !was.sessions.some((s) => s.id === sessionId) ? {} : { split: sessionId, focused: "split" },
      );
      get().show();
    },

    closeSplit: (engagementId) => {
      const was = get().byEngagement[engagementId];
      if (!was?.split) return;
      const inside = document.getElementById(SPLIT_PANE_ID)?.contains(document.activeElement) ?? false;
      patch(engagementId, () => ({ split: null, focused: "main" }));
      if (inside) get().requestFocus();
    },

    sendToTerminal: async (engagementId, hostId, text) => {
      const gen = generation;
      await get().load(engagementId);
      if (gen !== generation) return;
      // The listing failed: opening another session could double one already running. The panel says why.
      if (!get().byEngagement[engagementId]?.loaded) return get().show(false);
      if (focusedSession(engagementId) === null) await spawn(engagementId, hostId, "main");
      if (gen !== generation) return;
      const sessionId = focusedSession(engagementId);
      if (sessionId === null) return get().show(false);
      const startedAt = openedAt.get(sessionId);
      const waitForShell = startedAt !== undefined && Date.now() - startedAt < STARTING_MS;
      set({ send: { engagementId, sessionId, text: sendableText(text), waitForShell } });
      // Shows the panel if hidden, and focuses the focused pane: the one the text goes to.
      get().show();
    },

    sent: (request) => {
      if (get().send === request) set({ send: null });
    },

    setFocused: (engagementId, pane) => {
      const was = get().byEngagement[engagementId] ?? EMPTY;
      markUsed(pane === "split" ? was.split : was.selected);
      if (was.focused !== pane) patch(engagementId, () => ({ focused: pane }));
    },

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
      forgetBracketedPaste(sessionId);
      void sessionEnded(sessionId);
      usedAt.delete(sessionId);
      patch(engagementId, (was) => {
        const panes = panesAfterClose(was.sessions.map((s) => s.id), was, sessionId);
        return {
          sessions: was.sessions.filter((s) => s.id !== sessionId),
          ...panes,
          focused: panes.split === null ? "main" : was.focused,
          error: null,
        };
      }, gen);
      // The vault locked while the close was out: the tabs were forgotten, not closed, so the panel stays as it was.
      if (gen !== generation) return;
      if ((get().byEngagement[engagementId]?.sessions.length ?? 0) === 0) get().hide();
    },

    reset: () => {
      generation += 1;
      loading.clear();
      opening.clear();
      set({ byEngagement: {}, maximized: false, send: null });
    },
  };
});

// Changing Target, from the Explorer, the Target picker or a host's page coming into view, selects that host's terminal
// tab (RAV-138). One way only: selecting a terminal tab never changes Target.
useTargetStore.subscribe((now, was) => {
  for (const [engagementId, hostId] of Object.entries(now.byEngagement)) {
    if (was.byEngagement[engagementId] !== hostId) useTerminalPanelStore.getState().followTarget(engagementId, hostId);
  }
});

/** One engagement's terminal tabs, empty until they load. */
export const useEngagementSessions = (engagementId: string): EngagementSessions =>
  useTerminalPanelStore((s) => s.byEngagement[engagementId] ?? EMPTY);

/**
 * The session in the engagement's focused pane (design spec §2.3), or null with none open: what Screenshot and Send to
 * terminal act on.
 */
export function focusedSession(engagementId: string): string | null {
  return activeSession(useTerminalPanelStore.getState().byEngagement[engagementId] ?? EMPTY);
}
