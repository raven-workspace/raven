import { OWN_SCOPE, variableScope, variablesAfter, type SessionVariables } from "../../engines/capture";
import { lineVariableChanges } from "../../engines/capture/housekeeping";
import { api } from "../../lib/api";
import { reportError } from "../../lib/lockSignal";
import type { CapturedCommand } from "../../types/terminal";

// The variables each terminal session's shells hold from their typed lines (docs/specs/terminal.md §7, RAV-377), in
// memory only: never written to the vault, and gone when the session ends or the webview reloads.

/** By session, then by shell (`variableScope`). */
const bySession = new Map<string, Map<string, SessionVariables>>();

const NONE: SessionVariables = new Map();

/** The variables the shell that ran `command` held before it, and Raven's own shell's, where its outer command ran. */
export function variablesFor(command: Pick<CapturedCommand, "sessionId" | "caughtShell">): {
  variables: SessionVariables;
  outerVariables: SessionVariables;
} {
  const scopes = bySession.get(command.sessionId);
  return {
    variables: scopes?.get(variableScope(command)) ?? NONE,
    outerVariables: scopes?.get(OWN_SCOPE) ?? NONE,
  };
}

/**
 * Takes in what a finished command did to its shell's variables, once Capture is done with it (filed or skipped
 * alike), so each command is read once and in order. A command of Raven's own shell means every caught shell in the
 * session has ended (it ran inside one of that shell's commands, which only then finishes), so theirs go: the next
 * `ssh` starts with its own. Keeping a value that names a host by name needs the engagement's hosts, read only for a
 * line that assigns or unsets something; when they can't be read (the vault locked), only IPs and CIDRs are kept, so
 * a host name it assigned goes rather than leaving an older value in place.
 */
export async function takeInVariables(command: CapturedCommand): Promise<void> {
  const scope = variableScope(command);
  let scopes = bySession.get(command.sessionId);
  if (scope === OWN_SCOPE && scopes) for (const key of [...scopes.keys()]) if (key !== OWN_SCOPE) scopes.delete(key);
  const vars = scopes?.get(scope) ?? NONE;
  if (lineVariableChanges(command.command, vars).size === 0) return;
  const known = await Promise.all([api.engagementGet(command.engagementId), api.hostsList(command.engagementId)]).catch(
    (e: unknown) => {
      reportError(e);
      return null;
    },
  );
  const next = variablesAfter(vars, command.command, known?.[1] ?? [], known?.[0].domain ?? "");
  if (!next) return;
  if (!scopes) bySession.set(command.sessionId, (scopes = new Map()));
  if (next.size) scopes.set(scope, next);
  else scopes.delete(scope);
}

/** The session ended: its shells, and their variables, are gone. */
export function forgetSessionVariables(sessionId: string): void {
  bySession.delete(sessionId);
}

/** Forgets every session's, as a new app run starts with none (the tests' fresh fake terminal). */
export function resetSessionVariables(): void {
  bySession.clear();
}
