import { useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router";
import { PIVOT_GOALS, type FillInput } from "../../../engines/checklist/index";
import { useLibrary } from "../../../engines/library/store";
import { engagementStuck, hostStuck, type StuckLine } from "../../../engines/stuck/index";
import { cx } from "../../../lib/cx";
import { isDialogOpen, isRavenEscape } from "../../../lib/keys";
import type { Host } from "../../../types/host";
import { shortHostName } from "../../../lib/hostName";
import { XIcon } from "@phosphor-icons/react";
import { BELOW_TITLE_BAR, HintLine, IconButton, LoadingState, labelClass, queryState, useDrawerPresence, type Hint } from "../../../ui/index";
import { useCredFill } from "../../checklist/credPick";
import { CommandList } from "../../checklist/CommandList/CommandList";
import { commandText, type FilledCommand } from "../../commands/filledCommand";
import { goalCommands } from "../../checklist/goalCommands";
import { useChecklist } from "../../checklist/queries";
import { useTunnels } from "../../network/queries";
import { useEngagementServices } from "../../services/queries";
import { useCredAttempts, useCredentials, useUsernames } from "../../credentials/queries";
import { sectionPath } from "../../engagements/sections/sections";
import { useHosts } from "../../hosts/queries";
import { useLog } from "../../log/queries";
import { useNote } from "../../notes/queries";
import { noteKey, useNotesStore } from "../../notes/useNotesStore";
import { useSettings, settingsFill } from "../../settings/queries";
import { useEngagement } from "../../engagements/queries";
import "./StuckView.scss";

const WIDTH = 440;
const HINTS: Hint[] = [
  { keys: "Esc", label: "close", priority: 1 },
  { keys: "H", label: "toggle", priority: 2 },
];
const PIVOT_IDS = new Set(PIVOT_GOALS.map((g) => g.id));

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="stuck-view__section">
      <h3 className={labelClass}>{title}</h3>
      {children}
    </section>
  );
}

const nudgeCommands = (prefix: string, nudges: { label: string; command: string }[]): FilledCommand[] =>
  nudges.map((n, i) => commandText({ id: `${prefix}:${i}`, title: n.label, text: n.command }));

/**
 * Stuck view (`H`): a slide-over on the host view with what to try next, all on one screen. Open or closed is the
 * host view's state; Esc is caught in the capture phase, ahead of the shell's own Esc (which would leave the host).
 */
export function StuckView({
  engagementId,
  host,
  open,
  onClose,
  onOpenGoal,
}: {
  engagementId: string;
  host: Host;
  open: boolean;
  onClose: () => void;
  onOpenGoal: (goalId: string) => void;
}) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if (!isRavenEscape(e) || e.defaultPrevented || isDialogOpen()) return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [open]);

  // After a jump to a goal, the goal keeps the focus: closing must not hand it back to the opener.
  const skipRestoreRef = useRef(false);
  // Slides in from the right edge like the other drawers, and back out before it unmounts.
  const [present, root] = useDrawerPresence<HTMLElement>(open);
  if (!present) return null;
  return (
    <Body
      root={root}
      engagementId={engagementId}
      host={host}
      onClose={onClose}
      skipRestoreRef={skipRestoreRef}
      onOpenGoal={(id) => {
        skipRestoreRef.current = true;
        onOpenGoal(id);
      }}
    />
  );
}

function Body({ root, engagementId, host, onClose, onOpenGoal, skipRestoreRef }: { root: React.RefObject<HTMLElement | null>; engagementId: string; host: Host; onClose: () => void; onOpenGoal: (goalId: string) => void; skipRestoreRef: React.RefObject<boolean> }) {
  // Focus the panel on open and give focus back on close, like the notes panel.
  useEffect(() => {
    const active = document.activeElement;
    const back = active instanceof HTMLElement && active !== document.body ? active : null;
    const panel = root.current;
    panel?.focus();
    skipRestoreRef.current = false;
    return () => {
      // Runs after the exit slide: only take focus back if nothing else has it since.
      const now = document.activeElement;
      const idle = now === null || now === document.body || (panel?.contains(now) ?? false);
      if (!skipRestoreRef.current && idle && back?.isConnected) back.focus();
    };
  }, [root, skipRestoreRef]);

  // The short host name, as in the command lists below; the heading's tooltip keeps the full one.
  const title = `Stuck on ${shortHostName(host.name)}`;
  return (
    <aside
      ref={root}
      tabIndex={-1}
      data-hint-surface
      aria-label={title}
      style={{ width: WIDTH }}
      className={cx("stuck-view", BELOW_TITLE_BAR)}
    >
      <header className="stuck-view__header">
        <h2 className="stuck-view__title" title={`Stuck on ${host.name}`}>{title}</h2>
        <IconButton icon={XIcon} label="Close" shortcut="Esc" onClick={onClose} />
      </header>
      <div className="stuck-view__body">
        <StuckContent engagementId={engagementId} host={host} onOpenGoal={onOpenGoal} />
      </div>
      <footer className="stuck-view__footer">
        <HintLine hints={HINTS} ariaLabel="Stuck view shortcuts" />
      </footer>
    </aside>
  );
}

/**
 * What to try next on `host`, all on one screen: the stuck view's content. The workspace shell's host page shows it as
 * its Stuck? work tab (design §2.2); the engagement shell shows it in the slide-over above.
 */
export function StuckContent({ engagementId, host, onOpenGoal }: { engagementId: string; host: Host; onOpenGoal: (goalId: string) => void }) {
  const hostsQ = useHosts(engagementId);
  const engagement = useEngagement(engagementId);
  const library = useLibrary();
  const settings = useSettings();
  const log = useLog(engagementId);
  const { byOwner, query: checklistQ } = useChecklist(engagementId);
  const { servicesByHost, query: servicesQ } = useEngagementServices(engagementId);
  const { tunnels, query: tunnelsQ } = useTunnels(engagementId);
  const note = useNote(engagementId, host.id);
  const pending = useNotesStore((s) => s.pending[noteKey({ engagementId, hostId: host.id })]);
  const creds = useCredFill(engagementId, host);
  const credsQ = useCredentials(engagementId);

  const hosts = hostsQ.data;
  const eng = engagement.data;
  // Every query the body reads: a failed checklist would otherwise look like "nothing skipped", and failed tunnels
  // would quietly change the filled commands.
  const queries = [hostsQ, engagement, settings, servicesQ, log, note, credsQ, checklistQ, tunnelsQ];

  if (queries.some((q) => q.error)) return queryState(queries, "this host");
  if (!hosts || !eng || !settings.data || !servicesQ.data || !log.data || !credsQ.data || !checklistQ.data || !tunnelsQ.data) {
    return <LoadingState label="this host" />;
  }
  const s = hostStuck({
    host, engagement: eng, hosts, servicesByHost, state: byOwner.get(host.id) ?? {},
    entries: log.data ?? [], hostNote: pending?.body ?? note.data?.body ?? "",
    library: library.commands,
  });
  const input: FillInput = {
    host, engagement: eng, hosts, servicesByHost, tunnels,
    ...settingsFill(settings.data), cred: creds.cred,
  };
  const filled = s.commands
    .map((c) => ({ ...c, commands: goalCommands(c.goalId, input, eng, library.commands).commands }))
    .filter((c) => c.commands.length > 0);
  const after = s.phase === "after-foothold";
  const empty =
    s.hints.length === 0 &&
    s.threads.length === 0 &&
    (after
      ? filled.length === 0 && s.notes.trim() === ""
      : s.skipped.length + s.unidentified.length + s.untouched.length === 0);
  return (
    <>
      <p className="stuck-view__text">{s.phase === "after-foothold" ? "After a foothold" : "Before a foothold"}</p>
      {s.phase === "before-foothold" ? (
        <>
          {s.skipped.length > 0 && (
            <Section title="Skipped steps">
              <ul className="stuck-view__list">
                {s.skipped.map((g) => (
                  <li key={g.goalId}>
                    <button type="button" onClick={() => onOpenGoal(g.goalId)} className="stuck-view__goal">
                      {g.title}
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {s.unidentified.length > 0 && (
            <Section title="Unidentified services">
              {s.unidentified.map((u) => (
                <div key={u.service.id} className="stuck-view__group">
                  <p className="stuck-view__service">
                    <span className="stuck-view__code">{u.service.port}/{u.service.protocol}</span>
                    <span className="stuck-view__code stuck-view__code--truncate" title={u.service.nmapService ?? undefined}>{u.service.nmapService ?? ""}</span>
                    <span className="stuck-view__reason">{u.reason === "guess" ? "nmap is guessing" : "no version"}</span>
                  </p>
                  <CommandList commands={nudgeCommands(u.service.id, u.nudges)} hostName={shortHostName(host.name)} />
                </div>
              ))}
            </Section>
          )}
          {s.untouched.length > 0 && (
            <Section title="Never touched">
              <ul className="stuck-view__list">
                {s.untouched.map((v) => (
                  <li key={v.id} className="stuck-view__untouched">
                    <span className="stuck-view__code stuck-view__code--soft">{v.port}/{v.protocol}</span>
                    <span className="stuck-view__product" title={v.confirmedProduct ?? v.nmapService ?? undefined}>{v.confirmedProduct ?? v.nmapService ?? ""}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      ) : (
        <>
          {filled.length > 0 && (
            <Section title="Commands to try">
              {filled.map((c) => (
                <div key={c.goalId} className="stuck-view__group">
                  <p className="stuck-view__text stuck-view__text--strong">{c.title}</p>
                  <CommandList commands={c.commands} hostName={shortHostName(host.name)} />
                </div>
              ))}
            </Section>
          )}
          {s.notes.trim() !== "" && (
            <Section title="Notes">
              <pre className="stuck-view__notes">{s.notes}</pre>
            </Section>
          )}
        </>
      )}
      {s.threads.length > 0 && (
        <Section title="Open threads">
          <ul className="stuck-view__list">
            {s.threads.map((t) => <li key={t.line} className="stuck-view__text">{t.text}</li>)}
          </ul>
        </Section>
      )}
      {empty && <p className="stuck-view__text stuck-view__text--muted">Nothing obvious left on this host</p>}
      {s.hints.map((h) => <p key={h} className="stuck-view__text stuck-view__text--muted">{h}</p>)}
    </>
  );
}

const AREAS: { id: StuckLine["area"]; label: string }[] = [
  { id: "foothold", label: "Foothold" },
  { id: "credentials", label: "Credentials" },
  { id: "privesc", label: "Privesc" },
  { id: "lateral", label: "Lateral" },
];

/**
 * Engagement-wide leads, always open in the Engagement checklist's left column (design spec §5.6, Stuck check): the head
 * with the lead count, then each area's leads. Each line opens its host, or scrolls to its engagement goal. Unreviewed
 * access is left out: New access, right below, lists it with its Reviewed button.
 */
export function EngagementStuckCheck({ engagementId }: { engagementId: string }) {
  const navigate = useNavigate();
  const hostsQ = useHosts(engagementId);
  const engagement = useEngagement(engagementId);
  const library = useLibrary();
  const { byOwner, query: checklistQ } = useChecklist(engagementId);
  const { servicesByHost, query: servicesQ } = useEngagementServices(engagementId);
  const { tunnels, query: tunnelsQ } = useTunnels(engagementId);
  const credentialsQ = useCredentials(engagementId);
  const attemptsQ = useCredAttempts(engagementId);
  const usernamesQ = useUsernames(engagementId);

  // Leads from half-loaded data would be wrong (an unloaded checklist reads as "nothing done"), so wait for all of it.
  const queries = [hostsQ, engagement, servicesQ, checklistQ, tunnelsQ, credentialsQ, attemptsQ, usernamesQ];
  // Failed or still loading: say so (never a blank pane while the stuck check waits for its data).
  const state = queryState(queries, "the stuck check");
  const hosts = hostsQ.data;
  const eng = engagement.data;
  const credentials = credentialsQ.data;
  const attempts = attemptsQ.data;
  const usernames = usernamesQ.data;
  const loaded = !!servicesQ.data && !!checklistQ.data && !!tunnelsQ.data;
  // Recomputed only when the data changes.
  const lines = useMemo(
    () =>
      loaded && hosts && eng && credentials && attempts && usernames
        ? engagementStuck({ engagement: eng, hosts, servicesByHost, byOwner, credentials, attempts, usernames, tunnels, library: library.commands })
            .filter((l) => !l.unreviewedAccess)
        : [],
    [loaded, eng, hosts, servicesByHost, byOwner, credentials, attempts, usernames, tunnels, library],
  );
  const head = (count?: number) => (
    <div className="stuck-check__head">
      <h2 className={cx(labelClass, "stuck-check__heading")}>Stuck check</h2>
      {count !== undefined && <span className="stuck-check__total">{count} {count === 1 ? "lead" : "leads"}</span>}
    </div>
  );
  if (state) return <>{head()}{state}</>;
  if (!loaded || !hosts || !eng || !credentials || !attempts || !usernames) return <>{head()}<LoadingState label="the stuck check" /></>;

  const go = (l: StuckLine) => {
    // Pivot leads (dual-homed, no tunnel) are answered in Network, with that host focused.
    if (l.hostId && l.goalId && PIVOT_IDS.has(l.goalId)) void navigate(sectionPath(engagementId, "network"), { state: { hostId: l.hostId } });
    else if (l.hostId) void navigate(`/e/${engagementId}/h/${l.hostId}`, l.goalId ? { state: { goalId: l.goalId } } : undefined);
    else if (l.goalId) document.querySelector(`[data-goal-id="${l.goalId}"]`)?.scrollIntoView?.({ block: "center" });
  };

  if (lines.length === 0) {
    return (
      <>
        {head(0)}
        <p className="stuck-check__empty">No leads: nothing obvious left.</p>
      </>
    );
  }
  return (
    <>
      {head(lines.length)}
      {AREAS.map(({ id, label }) => {
        const group = lines.filter((l) => l.area === id);
        if (group.length === 0) return null;
        return (
          <section key={id} aria-label={label} className="stuck-check__area">
            <h3 className="stuck-check__area-title">{label} <span className="stuck-check__count">{group.length}</span></h3>
            <ul className="stuck-check__list">
              {group.map((l, i) => {
                // The subject (host or credential) over its state: two elements, never one dashed string.
                const parts = (
                  <>
                    {l.subject !== null && (
                      <>
                        <span className="stuck-check__subject" title={l.subject}>{l.subject}</span>{" "}
                      </>
                    )}
                    <span className={cx("stuck-check__text", l.subject === null && "stuck-check__text--alone")}>{l.text}</span>
                  </>
                );
                return (
                  <li key={i}>
                    {l.hostId || l.goalId ? (
                      // A selectable list row (DESIGN.md: no grey text links for actions), at least 28px tall.
                      <button type="button" onClick={() => go(l)} className="stuck-check__line stuck-check__line--action">
                        {parts}
                      </button>
                    ) : (
                      <span className="stuck-check__line">{parts}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}
