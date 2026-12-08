import { create } from "zustand";
import { boardRoute, closeTab, dropTabs, isRestored, parseStored, routeKey, storedForm, tabsStorageKey, visit, type EditorTab } from "../../engines/tabs";

interface EditorTabsState {
  /** Each engagement's open tabs, in memory: routes with their search and hash. Cleared on lock. */
  byEngagement: Record<string, readonly EditorTab[]>;
  /**
   * Loads an engagement's stored tabs when memory has none yet (the first visit since unlock), and says which route
   * was active when it was left, if that tab is still open.
   */
  restore: (engagementId: string) => string | null;
  /**
   * What `restore` would return, without loading anything: the route opening the engagement will show, or null for
   * its board. The Dashboard's Resume box names its tab with it (design §4.3).
   */
  peek: (engagementId: string) => string | null;
  /** The route came into view: its page's tab takes it, or opens at the end. */
  visit: (engagementId: string, route: string) => void;
  /** Closes the tab with `key`; when it was active (`route` is the route in view), returns the route to show next. */
  close: (engagementId: string, key: string, route: string) => string | null;
  /** The engagement's open tab for the page `key`, if there is one. */
  find: (engagementId: string, key: string) => EditorTab | undefined;
  /**
   * Closes the active tab with `key` and says where to go: back to `back`'s tab if it is still open, else the tab
   * beside the closed one, as ⌘W picks, else the board.
   */
  closeAndReturn: (engagementId: string, key: string, route: string, back: string | null) => string;
  /** Takes out the tabs of pages that are gone (a deleted host or finding). */
  drop: (engagementId: string, keys: ReadonlySet<string>) => void;
  /** A deleted engagement's tabs go, from memory and from disk. */
  forget: (engagementId: string) => void;
  reset: () => void;
}

/** The engagement's last active route per engagement, so a return to it shows what was in view (memory only). */
const lastActive = new Map<string, string>();
/** The last active route whose tab is restored: what a restore shows when the active tab isn't restored (RAV-115). */
const lastRestored = new Map<string, string>();

const keyOf = (engagementId: string, route: string | undefined) => (route ? routeKey(engagementId, route) : null);

/**
 * Only route ids reach disk (pathnames: no labels, searches or hashes), and only the tabs a restore brings back. A
 * storage failure only costs the restore.
 */
function save(engagementId: string, tabs: readonly EditorTab[]) {
  try {
    const active = keyOf(engagementId, lastActive.get(engagementId));
    const previous = keyOf(engagementId, lastRestored.get(engagementId));
    localStorage.setItem(tabsStorageKey(engagementId), storedForm(tabs, active, previous));
  } catch {
    /* private mode or a full disk: the tabs still work for this session */
  }
}

function load(engagementId: string): string | null {
  try {
    return localStorage.getItem(tabsStorageKey(engagementId));
  } catch {
    return null;
  }
}

/**
 * Coming into an engagement: the tabs to load from disk (null when memory has them already, since the first visit
 * after unlock), and the route that was active when it was left, if that tab is still open. `restore` and `peek` both
 * read it, so the Resume box names the tab that opening the engagement shows.
 */
function entry(byEngagement: Record<string, readonly EditorTab[]>, engagementId: string) {
  if (byEngagement[engagementId]) return { tabs: null, active: lastActive.get(engagementId) ?? null };
  return parseStored(engagementId, load(engagementId));
}

/**
 * The editor tabs of each engagement (design §2.1). The route in view is always the active tab: the workspace shell
 * reports each route with `visit`, and the tab list only shows and closes what it holds.
 */
export const useEditorTabsStore = create<EditorTabsState>()((set, get) => ({
  byEngagement: {},
  restore: (engagementId) => {
    const { tabs, active } = entry(get().byEngagement, engagementId);
    if (tabs) set((s) => ({ byEngagement: { ...s.byEngagement, [engagementId]: tabs } }));
    return active;
  },
  peek: (engagementId) => entry(get().byEngagement, engagementId).active,
  visit: (engagementId, route) => {
    const before = get().byEngagement[engagementId] ?? [];
    const tabs = visit(engagementId, before, route);
    const key = routeKey(engagementId, route);
    if (!key) return;
    lastActive.set(engagementId, route);
    if (isRestored(key)) lastRestored.set(engagementId, route);
    if (tabs !== before) set((s) => ({ byEngagement: { ...s.byEngagement, [engagementId]: tabs } }));
    save(engagementId, tabs);
  },
  close: (engagementId, key, route) => {
    const before = get().byEngagement[engagementId] ?? [];
    const { tabs, next } = closeTab(before, key, routeKey(engagementId, route));
    if (tabs === before) return null;
    set((s) => ({ byEngagement: { ...s.byEngagement, [engagementId]: tabs } }));
    save(engagementId, tabs);
    return next;
  },
  find: (engagementId, key) => get().byEngagement[engagementId]?.find((t) => t.key === key),
  closeAndReturn: (engagementId, key, route, back) => {
    const next = get().close(engagementId, key, route);
    const backKey = back ? routeKey(engagementId, back) : null;
    const backTab = backKey ? get().find(engagementId, backKey) : undefined;
    return backTab?.route ?? next ?? boardRoute(engagementId);
  },
  drop: (engagementId, keys) => {
    const before = get().byEngagement[engagementId] ?? [];
    const tabs = dropTabs(before, keys);
    if (tabs === before) return;
    set((s) => ({ byEngagement: { ...s.byEngagement, [engagementId]: tabs } }));
    save(engagementId, tabs);
  },
  forget: (engagementId) => {
    lastActive.delete(engagementId);
    lastRestored.delete(engagementId);
    try {
      localStorage.removeItem(tabsStorageKey(engagementId));
    } catch {
      /* nothing stored, or storage unavailable */
    }
    set((s) => {
      const byEngagement = { ...s.byEngagement };
      delete byEngagement[engagementId];
      return { byEngagement };
    });
  },
  reset: () => {
    lastActive.clear();
    lastRestored.clear();
    set({ byEngagement: {} });
  },
}));
