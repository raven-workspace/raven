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

/** What a Send did: typed the text, or held it back because its `lines` would each run as they arrive (RAV-157). */
export type SendResult = { held: false } | { held: true; lines: number };

/** Send to terminal: type `text` unless held back; `anyway` (the second press of a held-back Send) skips the check. */
export type SendToTerminal = (text: string, options?: { anyway?: boolean }) => SendResult;

/**
 * Send to terminal for the engagement in view: types the text into its focused pane without Enter and focuses that
 * pane, showing the panel or opening a session pinned to the Target first (`sendToTerminal`). A multi-line command for
 * a shell that has bracketed paste off, as its pane last read it, is held back instead and types nothing
 * (`heldBackLines`): the caller warns, and a second press sends it `anyway`. Null where there is no terminal panel.
 */
export function useSendToTerminal(): SendToTerminal | null {
  const engagementId = useContext(TerminalEngagementContext);
  if (engagementId === null) return null;
  return (text, { anyway = false } = {}) => {
    if (!anyway) {
      const session = focusedSession(engagementId);
      const lines = heldBackLines(sendableText(text), session === null ? null : bracketedPaste(session));
      if (lines > 0) return { held: true, lines };
    }
    const target = useTargetStore.getState().byEngagement[engagementId] ?? null;
    void useTerminalPanelStore.getState().sendToTerminal(engagementId, target, text);
    return { held: false };
  };
}
