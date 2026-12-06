import { useEffect } from "react";
import { create } from "zustand";
import type { Hint } from "./HintLine";

/**
 * Where a surface's group sits in the Shortcuts popover (design §6.6): under the page's own group, or in a column of its
 * own between the page's column and Everywhere (the terminal panel's Terminal group).
 */
export type SurfaceColumn = "page" | "own";

/** One group of keys that a kind of surface brings to whatever page shows it, and how many such surfaces are mounted. */
interface SurfaceShortcuts {
  title: string;
  hints: Hint[];
  column: SurfaceColumn;
  mounted: number;
}

interface PageShortcutsState {
  /** The keys of the page on screen, listed first under the title bar's shortcuts button. */
  page: { title: string; hints: Hint[] } | null;
  set: (page: { title: string; hints: Hint[] } | null) => void;
  /** Groups listed after the page's own, one per title, while at least one surface that brings it is mounted. */
  surfaces: SurfaceShortcuts[];
  mount: (title: string, hints: Hint[], column?: SurfaceColumn) => void;
  unmount: (title: string) => void;
}

export const usePageShortcutsStore = create<PageShortcutsState>((set) => ({
  page: null,
  set: (page) => set({ page }),
  surfaces: [],
  mount: (title, hints, column = "page") =>
    set((s) => {
      const was = s.surfaces.find((g) => g.title === title);
      if (!was) return { surfaces: [...s.surfaces, { title, hints, column, mounted: 1 }] };
      return { surfaces: s.surfaces.map((g) => (g === was ? { ...g, mounted: g.mounted + 1 } : g)) };
    }),
  unmount: (title) =>
    set((s) => ({
      surfaces: s.surfaces
        .map((g) => (g.title === title ? { ...g, mounted: g.mounted - 1 } : g))
        .filter((g) => g.mounted > 0),
    })),
}));

/** Lists this page's keys under the title bar's shortcuts button while the page is mounted. */
export function usePageShortcuts(title: string, hints: Hint[]) {
  useEffect(() => {
    const page = { title, hints };
    usePageShortcutsStore.getState().set(page);
    return () => {
      // A newer page may already have registered its own keys: clear only ours.
      if (usePageShortcutsStore.getState().page === page) usePageShortcutsStore.getState().set(null);
    };
  }, [title, hints]);
}

/**
 * Lists a surface's own keys under the title bar's shortcuts button, as a group of its own after the page's, while the
 * surface is mounted and `on`. Several surfaces of one kind on a page list their group once. `hints` should be a
 * module constant: the group keeps the first one mounted. `column: "own"` gives the group a column of its own.
 */
export function useSurfaceShortcuts(title: string, hints: Hint[], on = true, column: SurfaceColumn = "page") {
  useEffect(() => {
    if (!on) return;
    const store = usePageShortcutsStore.getState();
    store.mount(title, hints, column);
    return () => usePageShortcutsStore.getState().unmount(title);
  }, [title, hints, on, column]);
}
