import { create } from "zustand";

export const EXPLORER_KEY = "raven.explorer.open";

/** Open unless the owner closed it: it never hides on its own, even at 1100px (design §1.7). */
function storedOpen(): boolean {
  try {
    return localStorage.getItem(EXPLORER_KEY) !== "0";
  } catch {
    return true;
  }
}

interface ExplorerState {
  /** Whether the Explorer column shows. ⌘B or the rail's Explorer item toggles it. */
  open: boolean;
  /** Tree folders opened or folded by hand, by node id (`engines/explorer`), in memory only; the rest keep their default. */
  folders: Record<string, boolean>;
  /** The Add host dialog, which ⌘N opens even while the Explorer is closed. */
  addingHost: boolean;
  toggle: () => void;
  setFolder: (nodeId: string, open: boolean) => void;
  /** Opens every folder named, as revealing a row does. */
  openFolders: (nodeIds: readonly string[]) => void;
  setAddingHost: (adding: boolean) => void;
  reset: () => void;
}

/** The Explorer's own state (design §1.4). */
export const useExplorerStore = create<ExplorerState>()((set, get) => ({
  open: storedOpen(),
  folders: {},
  addingHost: false,
  toggle: () => {
    const open = !get().open;
    try {
      localStorage.setItem(EXPLORER_KEY, open ? "1" : "0");
    } catch {
      // Storage refused: the toggle still holds for this run.
    }
    set({ open });
  },
  setFolder: (nodeId, open) => set((s) => ({ folders: { ...s.folders, [nodeId]: open } })),
  openFolders: (nodeIds) =>
    set((s) => (nodeIds.every((id) => s.folders[id] === true) ? s : { folders: { ...s.folders, ...Object.fromEntries(nodeIds.map((id) => [id, true])) } })),
  setAddingHost: (addingHost) => set({ addingHost }),
  reset: () => set({ folders: {}, addingHost: false }),
}));
