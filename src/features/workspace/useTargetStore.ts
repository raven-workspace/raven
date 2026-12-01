import { create } from "zustand";

/** How many Target picks each engagement remembers, Target included: enough to fall back past a few deletes. */
export const TARGET_HISTORY = 10;

interface TargetState {
  /** The Target per engagement: the host last in view. Ids only, in memory, cleared on lock. */
  byEngagement: Record<string, string>;
  /** Each engagement's Target picks, most recent first, Target itself first; no host twice and none deleted. */
  history: Record<string, string[]>;
  pick: (engagementId: string, hostId: string) => void;
  /**
   * A host was deleted: it leaves the history, and if it was Target, Target falls back to the most recent earlier pick
   * that `exists` still, as closing the active editor in VS Code (`workbench.editor.focusRecentEditorAfterClose`) or
   * the active tab in kitty (`tab_switch_strategy previous`) goes to the one used before it (RAV-98). With none, the
   * engagement has no Target.
   */
  forget: (engagementId: string, hostId: string, exists?: (hostId: string) => boolean) => void;
  reset: () => void;
}

/**
 * Target, the host in view (GLOSSARY, design §1.3): the one piece of state behind the Target picker, the Explorer's
 * selected host, the host a new session pins, and the terminal tab the panel selects (RAV-138). The workspace shell
 * sets it from the page in view (a host's page or its notes), so selecting a host in the Explorer, picking one in the
 * Target picker and switching tabs all land here; a page with no host keeps the last one. Deleting Target's host moves
 * it to the one picked before (`forget`).
 */
export const useTargetStore = create<TargetState>()((set) => ({
  byEngagement: {},
  history: {},
  pick: (engagementId, hostId) =>
    set((s) => {
      const was = s.history[engagementId] ?? [];
      if (s.byEngagement[engagementId] === hostId && was[0] === hostId) return s;
      const history = [hostId, ...was.filter((id) => id !== hostId)].slice(0, TARGET_HISTORY);
      return {
        byEngagement: { ...s.byEngagement, [engagementId]: hostId },
        history: { ...s.history, [engagementId]: history },
      };
    }),
  forget: (engagementId, hostId, exists = () => true) =>
    set((s) => {
      const was = s.history[engagementId] ?? [];
      const history = was.filter((id) => id !== hostId && exists(id));
      const target = s.byEngagement[engagementId];
      if (target !== hostId) {
        return history.length === was.length ? s : { history: { ...s.history, [engagementId]: history } };
      }
      const byEngagement = { ...s.byEngagement };
      if (history[0] === undefined) delete byEngagement[engagementId];
      else byEngagement[engagementId] = history[0];
      return { byEngagement, history: { ...s.history, [engagementId]: history } };
    }),
  reset: () => set({ byEngagement: {}, history: {} }),
}));
