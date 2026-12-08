import { hostLogRoute } from "../../engines/tabs";

/**
 * What arrives with a way to the log: a screenshot notice's Edit (design spec §2.3) sends the entry to open and edit;
 * the host page (its facts and checklist, design §2.2) the entry to open.
 */
export type EditArrival = { editEntry: string; openEntry?: never } | { openEntry: string; editEntry?: never };

/**
 * Where to edit `entryId` in its Caption: the host's own log tab ("Log: forge", design §2.7), or for an entry with no
 * host the engagement's log filtered to entries with none.
 */
export const editInLog = (engagementId: string, hostId: string | null, entryId: string) => ({
  to: hostId ? hostLogRoute(engagementId, hostId) : `/e/${engagementId}/s/log?host=none`,
  state: { editEntry: entryId } satisfies EditArrival,
});

/** Where to read `entryId` from a host's page: its own log tab ("Log: forge", design §2.7), the entry open. */
export const openInLog = (engagementId: string, hostId: string, entryId: string) => ({
  to: hostLogRoute(engagementId, hostId),
  state: { openEntry: entryId } satisfies EditArrival,
});

/**
 * Where to read `entryId` from outside a host page (⌘K's Recent): in the workspace shell, the host's own log tab when
 * there is a host; otherwise the engagement's log. The entry is open either way.
 */
export const readInLog = (engagementId: string, hostId: string | null, entryId: string, workspace: boolean) =>
  hostId && workspace
    ? openInLog(engagementId, hostId, entryId)
    : { to: `/e/${engagementId}/s/log`, state: { openEntry: entryId } satisfies EditArrival };
