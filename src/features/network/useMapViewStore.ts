import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { isView, type View } from "../../engines/network/view";

interface MapViewState {
  /**
   * Each engagement's network map view (pan and zoom), once it has been moved: until then the map fits (design §5.2).
   * Kept across restarts; only engagement ids and three numbers reach disk.
   */
  byEngagement: Record<string, View>;
  set: (engagementId: string, view: View) => void;
  /** A deleted engagement's view goes. */
  forget: (engagementId: string) => void;
}

export const useMapViewStore = create<MapViewState>()(
  persist(
    (set) => ({
      byEngagement: {},
      set: (engagementId, view) => set((s) => ({ byEngagement: { ...s.byEngagement, [engagementId]: view } })),
      forget: (engagementId) =>
        set((s) => {
          if (!(engagementId in s.byEngagement)) return s;
          return { byEngagement: Object.fromEntries(Object.entries(s.byEngagement).filter(([k]) => k !== engagementId)) };
        }),
    }),
    {
      name: "raven.network.view",
      storage: createJSONStorage(() => localStorage),
      // A stored view that isn't one (an older shape, a hand edit) is dropped, and that map fits again.
      merge: (stored, current) => {
        const by = (stored as Partial<MapViewState> | undefined)?.byEngagement ?? {};
        return { ...current, byEngagement: Object.fromEntries(Object.entries(by).filter(([, v]) => isView(v))) };
      },
    },
  ),
);
