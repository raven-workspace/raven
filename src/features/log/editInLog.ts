/** What a screenshot notice's Edit (design spec §2.3) sends with its way here: the entry to open and edit. */
export interface EditArrival {
  editEntry: string;
}

/** The engagement log filtered to `hostId` (or to entries with no host), arriving to edit `entryId` in its Caption. */
export const editInLog = (engagementId: string, hostId: string | null, entryId: string) => ({
  to: `/e/${engagementId}/s/log?host=${hostId ? encodeURIComponent(hostId) : "none"}`,
  state: { editEntry: entryId } satisfies EditArrival,
});
