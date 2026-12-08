import type { BoardColumn, Host } from '../../types/host';
import type { AccessGrant } from '../../types/credentials';
import type { EngagementKind } from '../../types/engagement';
import type { ChecklistState } from '../../types/checklist';
import type { ChecklistGoal, ChecklistStage } from './types';

type Applicable = { stage: ChecklistStage; goals: ChecklistGoal[] }[];

const SHELL_GOALS = ['h-foot-shell', 'h-foot-creds', 'h-stab-shell', 'h-foot-arrived', 'h-orient-proof'];

const isDone = (state: ChecklistState, goalId: string) => state[goalId]?.status === 'done';
const isClosed = (state: ChecklistState, goalId: string) => {
  const s = state[goalId]?.status;
  return s === 'done' || s === 'na';
};

/** Whether the host has root, SYSTEM or admin access: its own access field, or an elevated grant on it. */
export function hasElevatedAccess(host: Host, grants: readonly AccessGrant[]): boolean {
  return host.access === 'root' || grants.some((g) => g.hostId === host.id && g.level !== 'user');
}

/**
 * The board column a host's checklist implies. Proof decides the late columns (on a client engagement, which has no
 * proof goal, elevated access does: RAV-171), shell goals decide privilege
 * escalation, elevated access (root on the host, or a root, SYSTEM or admin grant in `grants`) is at least Post-exploitation, any foothold work (or user access) is Initial foothold, and Vulnerability detection means
 * information gathering is finished (every applicable goal done or N/A, and at least one). Vulnerability
 * detection and lateral movement goals never move a host.
 */
export function derivedColumn(
  host: Host,
  state: ChecklistState,
  applicable: Applicable,
  grants: readonly AccessGrant[] = [],
  kind?: EngagementKind,
): BoardColumn {
  const goalsOf = (stageId: string) => applicable.filter((a) => a.stage.id === stageId).flatMap((a) => a.goals);
  const lateClosed = () => [...goalsOf('post-exploitation'), ...goalsOf('reporting')].every((g) => isClosed(state, g.id));
  const elevated = hasElevatedAccess(host, grants);
  // A client engagement has no proof goal, so elevated access stands in for it; a hidden proof tick (a filed proof
  // flag) plays no part there.
  if (kind === 'client' ? elevated : isDone(state, 'h-pe-proof')) return lateClosed() ? 'reporting' : 'post-exploitation';
  // Elevated access means privilege escalation is over, whatever the ticks say; on a lab or exam sim only proof and closed
  // late goals reach Reporting.
  if (elevated) return 'post-exploitation';
  if (SHELL_GOALS.some((id) => isDone(state, id))) return 'privilege-escalation';
  if (goalsOf('initial-foothold').some((g) => isDone(state, g.id)) || host.access !== 'none') return 'initial-foothold';
  const gathering = goalsOf('information-gathering');
  if (gathering.length > 0 && gathering.every((g) => isClosed(state, g.id))) return 'vulnerability-detection';
  return 'information-gathering';
}

/** The first applicable stage with an open goal, or null when everything applicable is closed. */
export function currentStage(state: ChecklistState, applicable: Applicable): ChecklistStage | null {
  for (const a of applicable) {
    if (a.stage.placement === 'engagement') continue;
    if (a.goals.some((g) => !isClosed(state, g.id))) return a.stage;
  }
  return null;
}
