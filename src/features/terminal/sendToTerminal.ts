import { createContext, useContext } from "react";
import { useTargetStore } from "../workspace/useTargetStore";
import { useTerminalPanelStore } from "./useTerminalPanelStore";

/**
 * The engagement whose terminal panel is on screen, for Send to terminal (design spec §2.2). The workspace shell's
 * engagement frame provides it; the engagement shell has no terminal, so it provides none and command blocks there show
 * no Send button.
 */
export const TerminalEngagementContext = createContext<string | null>(null);

/**
 * Send to terminal for the engagement in view: types the text into its focused pane without Enter and focuses that
 * pane, showing the panel or opening a session pinned to the Target first (`sendToTerminal`). Null where there is no
 * terminal panel.
 */
export function useSendToTerminal(): ((text: string) => void) | null {
  const engagementId = useContext(TerminalEngagementContext);
  if (engagementId === null) return null;
  return (text) => {
    const target = useTargetStore.getState().byEngagement[engagementId] ?? null;
    void useTerminalPanelStore.getState().sendToTerminal(engagementId, target, text);
  };
}
