import { applicableGoals, hostViewStages } from "../../engines/checklist";
import { examList, type ExamScope } from "../../engines/exam";
import { matchLine } from "../../engines/library/matcher";
import type { LibraryCommand } from "../../engines/library/types";
import type { ChecklistState } from "../../types/checklist";
import type { Engagement } from "../../types/engagement";
import type { Host } from "../../types/host";
import type { Service } from "../../types/service";
import type { LogEntry } from "../../types/log";

/** How many commands Next lists, and how many log entries Recent does, before anything is typed (design §6.3). */
export const NEXT_MAX = 5;
export const RECENT_MAX = 3;

/** The command lines a log entry records, one per line, empty lines dropped. */
export function loggedLines(entry: LogEntry): string[] {
  if (entry.content.kind !== "command") return [];
  return entry.content.blocks.flatMap((b) => (b.command ?? "").split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);
}

/** The host's log entries with a command, or the engagement's when there is no host: newest first, at most `max`. */
export function recentEntries(log: LogEntry[], hostId: string | null, max = RECENT_MAX): LogEntry[] {
  return log
    .filter((e) => loggedLines(e).length > 0 && (hostId === null || e.hostIds.includes(hostId)))
    .sort((a, b) => b.at - a.at)
    .slice(0, max);
}

/** The library commands the host's log shows already ran: each logged line read by the library's matchers. */
export function ranCommands(log: LogEntry[], hostId: string, library: LibraryCommand[]): Set<string> {
  const out = new Set<string>();
  for (const e of log) {
    if (!e.hostIds.includes(hostId)) continue;
    for (const line of loggedLines(e)) for (const c of matchLine(line, library)) out.add(c.id);
  }
  return out;
}

/** A Next command, with the step it is listed under: it fills as that step does on the Next tab. */
export interface NextCommand {
  command: LibraryCommand;
  msfMarker: boolean;
  goalId: string;
}

export interface NextInput {
  host: Host;
  engagement: Engagement;
  hosts: Host[];
  servicesByHost: Map<string, Service[]>;
  /** The host's checklist state. */
  state: ChecklistState;
  library: LibraryCommand[];
  exam: ExamScope;
  log: LogEntry[];
}

/**
 * The commands the host's Next tab lists (its board column's open steps, as `HostChecklist` picks them), in step
 * order and under the exam rules, minus any the log shows already ran: at most `max`, each once, under its first step.
 */
export function nextCommands(input: NextInput, max = NEXT_MAX): NextCommand[] {
  const { host, engagement, hosts, servicesByHost, state, library, exam, log } = input;
  const stage = hostViewStages(applicableGoals(host, engagement, hosts, servicesByHost)).find((g) => g.stage.id === host.boardColumn);
  if (!stage) return [];
  const ran = ranCommands(log, host.id, library);
  const seen = new Set<string>();
  const out: NextCommand[] = [];
  for (const goal of stage.goals) {
    const status = state[goal.id]?.status;
    if (status !== undefined && status !== "todo") continue;
    const { shown, msfMarker } = examList(library.filter((c) => c.goals.includes(goal.id)), exam);
    for (const c of shown) {
      if (seen.has(c.id) || ran.has(c.id)) continue;
      seen.add(c.id);
      out.push({ command: c, msfMarker: msfMarker.has(c.id), goalId: goal.id });
      if (out.length >= max) return out;
    }
  }
  return out;
}
