import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  AD_PLAYBOOKS,
  ENGAGEMENT_SETUP,
  PIVOT_GOALS,
  LATERAL_MOVEMENT_GOALS,
  engagementFacts,
  dcForFill,
  goalApplies,
  type ChecklistGoal,
  type FillInput,
} from "../../../engines/checklist/index";
import { playbookTriggers } from "../../../engines/credentials/state";
import type { Host } from "../../../types/host";
import { cx } from "../../../lib/cx";
import { Button, Disclosure, labelClass, queryState } from "../../../ui/index";
import { CleanupPanel } from "../../cleanup/CleanupPanel/CleanupPanel";
import { useCleanup } from "../../cleanup/queries";
import { EngagementStuckCheck } from "../../stuck/StuckView/StuckView";
import { useHosts } from "../../hosts/queries";
import { SECTIONS as ENGAGEMENT_SECTIONS, sectionPath } from "../../engagements/sections/sections";
import { useCredAttempts, useCredentials } from "../../credentials/queries";
import { useLog } from "../../log/queries";
import { jumpBehavior, useOutlineSpy } from "../../manual/ManualOutline/ManualOutline";
import { OutlineItem, OutlineTrack } from "../../manual/OutlineTrack/OutlineTrack";
import { AccessFlags } from "../AccessFlags/AccessFlags";
import { CommandsUsePicker } from "../CredentialPicker/CredentialPicker";
import { newCredLabels, useCredFill } from "../credPick";
import { useFilePickStore } from "../filePick";
import { usePortPickStore } from "../portPick";
import { useLibrary } from "../../../engines/library/store";
import { goalCommands } from "../goalCommands";
import { shortHostName } from "../../../lib/hostName";
import { GoalRow } from "../GoalRow/GoalRow";
import { PlaybookSection } from "../PlaybookSection/PlaybookSection";
import { useChecklist, useChecklistMutations } from "../queries";
import { useHops, useTunnels } from "../../network/queries";
import { useEngagementServices } from "../../services/queries";
import { syncChecklist } from "../sync";
import { useSettings, settingsFill } from "../../settings/queries";
import { useEngagement } from "../../engagements/queries";
import { RavenError } from "../../../types/errors";
import { blankHost } from "../../hosts/blankHost";
import "./EngagementChecklist.scss";

const EXAM_EMPTY = "Nothing allowed in an exam sim; do it by hand";

/** The sections, in order: the pane and "On this checklist" both come from this list; `id` is what the outline scrolls to. */
const SECTIONS = [
  { key: "setup", id: "checklist-setup", title: "Setup" },
  { key: "ad", id: "checklist-ad", title: "Active Directory" },
  { key: "lateral", id: "checklist-lateral", title: "Lateral movement" },
  { key: "cleanup", id: "checklist-cleanup", title: "Cleanup" },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];
const SECTION_IDS = SECTIONS.map((x) => x.id);

/** A section's progress: done of total, or (Cleanup) how many items are still open; undefined while loading. */
type Progress = { done: number; total: number } | { open: number | undefined };
/** As the section's head writes it ("9 of 10 done", "1 open") and as the outline does ("9/10", "1 open"). */
const progressText = (p: Progress, short: boolean): string =>
  "open" in p ? (p.open === undefined ? "" : `${p.open} open`) : short ? `${p.done}/${p.total}` : `${p.done} of ${p.total} done`;

/**
 * Network's key (1 to 7, by its place among the sections), for the note that points there. A function: sections.tsx
 * imports this file, so its list is read at render, not at load.
 */
const networkKey = () => ENGAGEMENT_SECTIONS.findIndex((x) => x.id === "network") + 1;

/** One row: a goal, the host it belongs to (a pivot step), and the group heading above it. */
interface Item { goal: ChecklistGoal; owner?: Host; group?: string }

/** Sub-heading above the first row of each group. */
const GroupHeading = ({ children }: { children: ReactNode }) => (
  <li role="presentation" className="engagement-checklist__group">
    <h4 className="engagement-checklist__group-title">{children}</h4>
  </li>
);

/** A section: its label and progress at the right, over a hairline, then its body. */
function ChecklistSection({ id, title, progress, children }: { id: string; title: string; progress: string; children: ReactNode }) {
  return (
    <section id={id} aria-label={title} className="engagement-checklist__section">
      <div className="engagement-checklist__section-head">
        <h2 className={cx(labelClass, "engagement-checklist__heading")}>{title}</h2>{" "}
        <span className="engagement-checklist__progress">{progress}</span>
      </div>
      {children}
    </section>
  );
}

/** A section's or playbook's finished rows, folded at its end so the open work comes first. */
function DoneFold({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <li className="engagement-checklist__done">
      <Disclosure label="Done and N/A" count={count} open={open} onOpenChange={setOpen}>
        <ul className="engagement-checklist__list">{children}</ul>
      </Disclosure>
    </li>
  );
}

export function EngagementChecklist() {
  useFilePickStore((s) => s.file); // a chip pick refills the rows' commands
  usePortPickStore((s) => s.picks); // a port pick refills them too
  const library = useLibrary(); // an import refills them too
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const hostsQ = useHosts(id);
  const engagement = useEngagement(id);
  const settings = useSettings();
  const log = useLog(id);
  const { byOwner } = useChecklist(id);
  const { servicesByHost, query: servicesQ } = useEngagementServices(id);
  const { tunnels } = useTunnels(id);
  const { hops } = useHops(id);
  const credentials = useCredentials(id).data ?? [];
  const attempts = useCredAttempts(id).data ?? [];
  const cleanup = useCleanup(id).data;
  const creds = useCredFill(id, { id }, "engagement");
  const { setStatus, setNotes } = useChecklistMutations(id);
  const [tick, setTick] = useState<{ ticking: boolean; message?: string; error?: string }>({ ticking: false });
  const paneRef = useRef<HTMLElement>(null);

  const hosts = hostsQ.data;
  const eng = engagement.data;
  const loadState = queryState([hostsQ, engagement, servicesQ, settings, log], "the engagement checklist");
  const ready = !loadState && !!hosts && !!eng && !!servicesQ.data;
  // The spy watches the sections once they are on the page.
  const spy = useOutlineSpy(paneRef, ready ? id : "", ready ? SECTION_IDS : []);
  if (!ready) return loadState;

  const facts = engagementFacts(eng, hosts);
  const state = byOwner.get(eng.id) ?? {};
  const entries = log.data ?? [];

  // Engagement goals have no host of their own: fill against the DC, else show each template unfilled.
  const dc = dcForFill(hosts, servicesByHost);
  const stand: Host = { ...(dc ?? blankHost(eng.id)), id: eng.id };
  const input: FillInput = {
    host: stand, engagement: eng, hosts, servicesByHost, tunnels,
    ...settingsFill(settings.data), cred: creds.cred,
  };
  // The Log section has no deep link to one entry yet: open the section.
  const openEntry = () => void navigate(sectionPath(id, "log"));

  const stateOf = (it: Item) => (it.owner ? byOwner.get(it.owner.id) ?? {} : state)[it.goal.id];
  const finished = (it: Item) => {
    const s = stateOf(it)?.status;
    return s === "done" || s === "na";
  };

  /** One goal row. A pivot step belongs to its dual-homed host: filled against that host, state and writes keyed on it. */
  const row = (it: Item) => {
    const { goal: g, owner } = it;
    const ownerId = owner?.id ?? eng.id;
    const rowInput = owner ? { ...input, host: owner } : input;
    const { commands, hadAny } = goalCommands(g.id, rowInput, eng, library.commands);
    const s = stateOf(it);
    return (
      <GoalRow
        key={`${ownerId}:${g.id}`}
        goal={g}
        state={s}
        commands={commands}
        evidence={(s?.evidence ?? []).map((ev) => {
          const e = entries.find((x) => x.id === ev.entryId);
          return { entryId: ev.entryId, label: e?.title ?? "", exists: !!e };
        })}
        emptyCommandsText={hadAny && commands.length === 0 ? EXAM_EMPTY : undefined}
        newCredLabels={newCredLabels(s?.completedAt, credentials)}
        onStatus={(goalId, status) => setStatus.mutate({ ownerId, goalId, status })}
        onNotes={(goalId, notes) => setNotes.mutate({ ownerId, goalId, notes })}
        onOpenEntry={openEntry}
        {...(owner ? { hostName: shortHostName(owner.name) } : {})}
      />
    );
  };
  /** Rows with a heading above each new group. */
  const grouped = (items: Item[]) =>
    items.map((it, i) => (
      <Fragment key={`${it.owner?.id ?? ""}:${it.goal.id}`}>
        {it.group && it.group !== items[i - 1]?.group && <GroupHeading>{it.group}</GroupHeading>}
        {row(it)}
      </Fragment>
    ));
  /** The open rows, then `extra`, then the finished rows folded. */
  const rows = (items: Item[], extra?: ReactNode) => {
    const done = items.filter(finished);
    return (
      <>
        {grouped(items.filter((it) => !finished(it)))}
        {extra}
        <DoneFold count={done.length}>{grouped(done)}</DoneFold>
      </>
    );
  };
  const tally = (items: Item[]) => ({ done: items.filter(finished).length, total: items.length });
  const plain = (goals: ChecklistGoal[]): Item[] => goals.map((goal) => ({ goal, ...(goal.group ? { group: goal.group } : {}) }));

  const setup = plain(ENGAGEMENT_SETUP.filter((g) => goalApplies(g, facts)));
  const playbooks = AD_PLAYBOOKS.map((p) => ({ ...p, items: plain(p.goals.filter((g) => goalApplies(g, facts))) }));
  const lateral: Item[] = [
    ...hosts.filter((h) => h.dualHomed === true).flatMap((h) => PIVOT_GOALS.map((goal) => ({ goal, owner: h, group: `Behind ${h.name}` }))),
    ...plain(LATERAL_MOVEMENT_GOALS),
  ];
  const lateralN = tally(lateral);
  const progress: Record<SectionKey, Progress> = {
    setup: tally(setup),
    ad: tally(playbooks.flatMap((p) => p.items)),
    lateral: lateralN,
    cleanup: { open: cleanup?.filter((c) => c.status === "open").length },
  };

  const opens = playbookTriggers({ engagement: eng, hosts, servicesByHost, credentials, attempts, hops });

  const bodies: Record<SectionKey, ReactNode> = {
    setup: <ul className="engagement-checklist__list">{rows(setup)}</ul>,
    ad: (
      <div className="engagement-checklist__playbooks">
        {playbooks.map((p) => {
          const n = tally(p.items);
          return (
            <PlaybookSection key={p.id} title={p.title} opensWhen={p.opensWhen} defaultOpen={opens[p.id]} progress={`${n.done} of ${n.total}`}>
              {rows(p.items)}
            </PlaybookSection>
          );
        })}
      </div>
    ),
    lateral: (
      <PlaybookSection
        title="Lateral movement"
        opensWhen="a host is dual-homed, or a credential hasn't been tried everywhere"
        defaultOpen={opens.lateral}
        progress={`${lateralN.done} of ${lateralN.total}`}
      >
        {rows(
          lateral,
          <li className="engagement-checklist__network-note">
            Tunnels and hops are in <Link to={sectionPath(id, "network")} className="engagement-checklist__network-link">Network</Link> ({networkKey()}).
          </li>,
        )}
      </PlaybookSection>
    ),
    cleanup: <CleanupPanel engagementId={id} hosts={hosts} entries={entries} domain={eng.domain} />,
  };
  const pickEntry = (i: number) => {
    const el = spy.jump(i, jumpBehavior());
    // The section's first control takes the focus, so the keys carry on from where the outline sent them.
    el?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  };

  const runTick = async () => {
    setTick({ ticking: true });
    try {
      const { rebuilt: n } = await syncChecklist({ engagementId: id, change: { entity: "log", id, change: "rebuilt" }, qc });
      setTick({ ticking: false, message: `Updated ${n} ${n === 1 ? "goal" : "goals"}` });
    } catch (e) {
      setTick({ ticking: false, error: RavenError.from(e).message });
    }
  };

  return (
    <section aria-label="Engagement checklist" className="engagement-checklist">
      <div className="engagement-checklist__body">
        <aside aria-label="Stuck check" className="engagement-checklist__leads">
          <EngagementStuckCheck engagementId={id} />
          <AccessFlags engagementId={id} hosts={hosts} attempts={attempts} credentials={credentials} />
        </aside>

        <div className="engagement-checklist__column">
          <div className="engagement-checklist__bar">
            <CommandsUsePicker credentials={creds.credentials} value={creds.cred} onChange={creds.pick} />
            {tick.error ? (
              <p role="alert" className="engagement-checklist__tick engagement-checklist__tick--error">{tick.error}</p>
            ) : (
              <p role="status" className="engagement-checklist__tick">{tick.message}</p>
            )}
            <Button size="sm" disabled={tick.ticking} onClick={() => void runTick()}>Tick from log</Button>
          </div>

          <section ref={paneRef} aria-label="Checklist" tabIndex={-1} className="engagement-checklist__pane">
            {SECTIONS.map((x) => (
              <ChecklistSection key={x.key} id={x.id} title={x.title} progress={progressText(progress[x.key], false)}>
                {bodies[x.key]}
              </ChecklistSection>
            ))}
          </section>
        </div>

        <aside aria-label="On this checklist" className="engagement-checklist__aside">
          {/* Sticky, so the label never scrolls away. */}
          <h2 data-outline-head="" className={cx(labelClass, "engagement-checklist__aside-head")}>On this checklist</h2>
          <nav aria-label="On this checklist" className="engagement-checklist__aside-nav">
            <OutlineTrack current={spy.current} entries={SECTIONS}>
              {SECTIONS.map((x, i) => (
                <OutlineItem key={x.key} index={i} current={spy.current} onPick={pickEntry} className="engagement-checklist__outline-entry">
                  <span className="outline-track__text">{x.title}</span>{" "}
                  <span className="engagement-checklist__outline-n">{progressText(progress[x.key], true)}</span>
                </OutlineItem>
              ))}
            </OutlineTrack>
          </nav>
        </aside>
      </div>
    </section>
  );
}
