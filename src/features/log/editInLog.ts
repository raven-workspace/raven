import { hostLogRoute } from "../../engines/tabs";

/** What a screenshot notice's Edit (design spec §2.3) sends with its way here: the entry to open and edit. */
export interface EditArrival {
  editEntry: string;
}

/**
 * Where to edit `entryId` in its Caption: the host's own log tab ("Log: forge", design §2.7), or for an entry with no
 * host the engagement's log filtered to entries with none.
 */
export const editInLog = (engagementId: string, hostId: string | null, entryId: string) => ({
  to: hostId ? hostLogRoute(engagementId, hostId) : `/e/${engagementId}/s/log?host=none`,
  state: { editEntry: entryId } satisfies EditArrival,
});
