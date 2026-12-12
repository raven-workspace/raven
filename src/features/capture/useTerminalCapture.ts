import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "../../lib/api";
import { drainCaptured, sessionEnded, shootFinished } from "./terminalCapture";

/**
 * Runs Capture while the vault is open: files every finished terminal command Rust holds, now and each time another
 * finishes. Mounted once, past the vault gate, so commands that finished behind the lock are filed on unlock.
 */
export function useTerminalCapture(): void {
  const qc = useQueryClient();
  useEffect(() => {
    let live = true;
    let stop: (() => void) | null = null;
    let stopExit: (() => void) | null = null;
    // From a promise, so a webview that can't listen (a test's partial API) only goes without Capture.
    void Promise.resolve()
      .then(() =>
        api.onTerminalFinished((event) => {
          // First, so a flag's pane is shot before anything else moves it.
          shootFinished(event);
          void drainCaptured(qc);
        }),
      )
      .then((unlisten) => {
        if (live) stop = unlisten;
        else unlisten();
      })
      .catch(() => {});
    // A shell that exited takes its variables with it (RAV-377), once the commands it finished are filed.
    void Promise.resolve()
      .then(() =>
        api.onTerminalExit((event) => {
          void drainCaptured(qc).then(() => sessionEnded(event.sessionId));
        }),
      )
      .then((unlisten) => {
        if (typeof unlisten !== "function") return;
        if (live) stopExit = unlisten;
        else unlisten();
      })
      .catch(() => {});
    void drainCaptured(qc);
    return () => {
      live = false;
      stop?.();
      stopExit?.();
    };
  }, [qc]);
}
