import { OWN_SCOPE, variableScope, variablesAfter, type SessionVariables } from "../../engines/capture";
import { lineVariableChanges } from "../../engines/capture/housekeeping";
import { api } from "../../lib/api";
import { reportError } from "../../lib/lockSignal";
import type { CapturedCommand } from "../../types/terminal";

// The variables each terminal session's shells hold from their typed lines (docs/specs/terminal.md §7, RAV-377). Never
// written to the vault: Rust keeps them with the session (`terminal_variables_set`), so a reloaded webview reads them
// back while the shell lives, and they go when the session ends. This is the webview's copy.

/** A session's shells' variables, by scope (`variableScope`), and the scope of the latest command taken in. */
interface SessionState {
  scopes: Map<string, SessionVariables>;
  last: string | null;
}

/** As Rust keeps it: JSON. */
interface Stored {
  scopes: Record<string, Record<string, string>>;
  last: string | null;
}

const bySession = new Map<string, SessionState>();
const NONE: SessionVariables = new Map();

function parse(text: string): SessionState {
  const fresh = (): SessionState => ({ scopes: new Map(), last: null });
  if (!text) return fresh();
  try {
    const stored = JSON.parse(text) as Stored;
    const scopes = new Map(
      Object.entries(stored.scopes ?? {}).map(([scope, vars]) => [scope, new Map(Object.entries(vars)) as SessionVariables]),
    );
    return { scopes, last: typeof stored.last === "string" ? stored.last : null };
  } catch {
    return fresh();
  }
}

/**
 * The session's state, read back from Rust the first time this webview needs it. When it can't be read (the vault
 * locked, the session gone), an empty one that isn't kept, so it never overwrites what Rust holds.
 */
async function stateOf(sessionId: string): Promise<{ state: SessionState; kept: boolean }> {
  const known = bySession.get(sessionId);
  if (known) return { state: known, kept: true };
  let text: string;
  try {
    text = await api.terminalVariablesGet(sessionId);
  } catch (e) {
    reportError(e);
    return { state: { scopes: new Map(), last: null }, kept: false };
  }
  // Another call may have read it meanwhile: its copy wins, so no change is lost.
  const state = bySession.get(sessionId) ?? parse(text);
  bySession.set(sessionId, state);
  return { state, kept: true };
}

/** Hands the session's state to Rust. A failure (the session is gone) only leaves this webview's copy. */
async function store(sessionId: string, state: SessionState): Promise<void> {
  const stored: Stored = {
    scopes: Object.fromEntries([...state.scopes].map(([scope, vars]) => [scope, Object.fromEntries(vars)])),
    last: state.last,
  };
  await api.terminalVariablesSet(sessionId, JSON.stringify(stored)).catch(reportError);
}

/**
 * The variables the shell that ran `command` held before it, and Raven's own shell's, where its outer command ran. A
 * caught shell's command whose scope isn't the session's latest has moved shells (`variableScope`): it reads none.
 */
export async function variablesFor(command: Pick<CapturedCommand, "sessionId" | "caughtShell">): Promise<{
  variables: SessionVariables;
  outerVariables: SessionVariables;
}> {
  const { state } = await stateOf(command.sessionId);
  const scope = variableScope(command);
  const moved = scope !== OWN_SCOPE && scope !== state.last;
  return {
    variables: moved ? NONE : (state.scopes.get(scope) ?? NONE),
    outerVariables: state.scopes.get(OWN_SCOPE) ?? NONE,
  };
}

/**
 * Takes in what a finished command did to its shell's variables, once Capture is done with it (filed or skipped
 * alike), so each command is read once and in order. A command of Raven's own shell means every caught shell in the
 * session has ended (it ran inside one of that shell's commands, which only then finishes), so theirs go: the next
 * `ssh` starts with its own. A caught shell's command in another scope than the latest has moved shells, and the one
 * it moved to starts empty. Keeping a value that names a host by name needs the engagement's hosts, read only for a
 * line that assigns or unsets something; when they can't be read (the vault locked), only IPs and CIDRs are kept, so a
 * host name it assigned goes rather than leaving an older value in place.
 */
export async function takeInVariables(command: CapturedCommand): Promise<void> {
  const { state, kept } = await stateOf(command.sessionId);
  const scope = variableScope(command);
  const before = JSON.stringify([[...state.scopes.keys()], state.last]);
  if (scope === OWN_SCOPE) for (const key of [...state.scopes.keys()]) if (key !== OWN_SCOPE) state.scopes.delete(key);
  if (scope !== OWN_SCOPE && scope !== state.last) state.scopes.delete(scope);
  state.last = scope;
  let changed = JSON.stringify([[...state.scopes.keys()], state.last]) !== before;
  const vars = state.scopes.get(scope) ?? NONE;
  if (lineVariableChanges(command.command, vars, command.exitCode).size > 0) {
    const known = await Promise.all([api.engagementGet(command.engagementId), api.hostsList(command.engagementId)]).catch(
      (e: unknown) => {
        reportError(e);
        return null;
      },
    );
    const next = variablesAfter(vars, command.command, known?.[1] ?? [], known?.[0].domain ?? "", command.exitCode);
    if (next) {
      if (next.size) state.scopes.set(scope, next);
      else state.scopes.delete(scope);
      changed = true;
    }
  }
  if (changed && kept) await store(command.sessionId, state);
}

/** The session ended: its shells, and their variables, are gone (Rust dropped its copy with the session). */
export function forgetSessionVariables(sessionId: string): void {
  bySession.delete(sessionId);
}

/** Forgets this webview's copies, as a new app run starts with none (the tests' fresh fake terminal). */
export function resetSessionVariables(): void {
  bySession.clear();
}
