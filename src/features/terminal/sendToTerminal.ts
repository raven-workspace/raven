import { createContext, useContext } from "react";
import { heldBackLines, sendableText } from "../../engines/terminal/sendText";
import { useTargetStore } from "../workspace/useTargetStore";
import { bracketedPaste } from "./bracketedPaste";
import { focusedSession, useTerminalPanelStore } from "./useTerminalPanelStore";

/**
 * The engagement whose terminal panel is on screen, for Send to terminal (design spec §2.2). The workspace shell's
 * engagement frame provides it; the engagement shell has no terminal, so it provides none and command blocks there show
 * no Send button.
 */
export const TerminalEngagementContext = createContext<string | null>(null);

/** Why a Send would be held back (RAV-157): its `lines` may each run as they arrive. `known`: the shell has bracketed paste off, rather than a mode no pane has read yet. */
export type LinesHold = { lines: number; known: boolean };

/** Send to terminal for one engagement: the multi-line check, and the typing. */
export interface SendToTerminal {
  /** Whether a Send of `text` would be held back now, checked against the focused pane's shell; null to send. */
  hold(text: string): LinesHold | null;
  /** Types `text` without Enter, whatever `hold` says (the caller's guard has already let it through). */
  type(text: string): void;
}

/**
 * Send to terminal for the engagement in view: `type` types the text into its focused pane without Enter and focuses
 * that pane, showing the panel or opening a session pinned to the Target first (`sendToTerminal`). `hold` says when a
 * multi-line command goes to a shell not known to have bracketed paste on (off as its pane last read it, or no pane has
 * read it, a session about to open included; `heldBackLines`): the caller's guard warns, and a second press sends it
 * anyway. Null where there is no terminal panel.
 */
export function useSendToTerminal(): SendToTerminal | null {
  const engagementId = useContext(TerminalEngagementContext);
  if (engagementId === null) return null;
  return {
    hold: (text) => {
      const session = focusedSession(engagementId);
      const mode = session === null ? null : bracketedPaste(session);
      const lines = heldBackLines(sendableText(text), mode);
      return lines > 0 ? { lines, known: mode === false } : null;
    },
    type: (text) => {
      const target = useTargetStore.getState().byEngagement[engagementId] ?? null;
      void useTerminalPanelStore.getState().sendToTerminal(engagementId, target, text);
    },
  };
}
