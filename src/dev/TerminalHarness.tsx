import { useEffect, useState } from "react";
import { TerminalView } from "../features/terminal/TerminalView/TerminalView";
import { api } from "../lib/api";
import type { Engagement } from "../types/engagement";
import type { SessionInfo } from "../types/terminal";
import { Button, Select } from "../ui";
import "./TerminalHarness.scss";

/**
 * Dev-only (`/__terminal`): one session drawn by `TerminalView`, to try the renderer before the terminal panel
 * (RAV-86) exists. Open a session in an engagement, run vim or htop, resize the window, and unmount and remount the
 * view to see it reattach with the session intact. "Close elsewhere" closes the session but leaves the view on it, so
 * the next key shows the ended notice (RAV-126). Under `npm run tauri:overhaul` the session is a real shell; in
 * `npm run dev:audit` it is the fake API's echo session.
 */
export default function TerminalHarness() {
  const [engagements, setEngagements] = useState<Engagement[]>([]);
  const [engagementId, setEngagementId] = useState<string>();
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionId, setSessionId] = useState<string>();
  const [mounted, setMounted] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    void api.engagementsList().then((list) => {
      setEngagements(list);
      setEngagementId((id) => id ?? list[0]?.id);
    });
  }, []);

  const refresh = (id: string, pick?: string) =>
    api.terminalList(id).then((list) => {
      setSessions(list);
      setSessionId(pick ?? list.at(-1)?.id);
    });

  useEffect(() => {
    if (!engagementId) return;
    void api.terminalList(engagementId).then(
      (list) => {
        setSessions(list);
        setSessionId(list.at(-1)?.id);
      },
      (e: unknown) => setError(String(e)),
    );
  }, [engagementId]);

  const spawn = async () => {
    if (!engagementId) return;
    setError(undefined);
    try {
      // The view attaches on mount and Rust redraws everything, so the spawn's own output can go nowhere.
      const info = await api.terminalSpawn(engagementId, null, 80, 24, () => {});
      await refresh(engagementId, info.id);
      setMounted(true);
    } catch (e) {
      setError(String(e));
    }
  };

  const close = async () => {
    if (!engagementId || !sessionId) return;
    await api.terminalClose(sessionId).catch((e: unknown) => setError(String(e)));
    await refresh(engagementId);
  };

  // As if another pane or the backend closed it: the view stays on the session and finds it gone.
  const closeElsewhere = () => {
    if (!sessionId) return;
    void api.terminalClose(sessionId).catch((e: unknown) => setError(String(e)));
  };

  return (
    <div data-testid="terminal-harness" className="terminal-harness">
      <div className="terminal-harness__bar">
        <Select
          aria-label="Engagement"
          placeholder="Engagement"
          value={engagementId}
          onValueChange={setEngagementId}
          options={engagements.map((e) => ({ value: e.id, label: e.name }))}
        />
        <Select
          aria-label="Session"
          placeholder="No session"
          value={sessionId}
          onValueChange={setSessionId}
          options={sessions.map((s, i) => ({ value: s.id, label: `${i + 1} ${s.hostName ?? "engagement"}` }))}
        />
        <Button size="sm" variant="primary" onClick={() => void spawn()} disabled={!engagementId}>
          New session
        </Button>
        <Button size="sm" onClick={() => setMounted((m) => !m)} disabled={!sessionId}>
          {mounted ? "Unmount view" : "Mount view"}
        </Button>
        <Button size="sm" onClick={() => void close()} disabled={!sessionId}>
          Close session
        </Button>
        <Button size="sm" onClick={closeElsewhere} disabled={!sessionId}>
          Close elsewhere
        </Button>
        <span className="terminal-harness__error">{error}</span>
      </div>
      <div className="terminal-harness__pane">
        {sessionId && mounted && (
          <TerminalView key={sessionId} sessionId={sessionId} onSessionError={(e, call) => setError(`${call}: ${e.message}`)} />
        )}
      </div>
    </div>
  );
}
