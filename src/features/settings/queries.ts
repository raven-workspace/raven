import { useQuery, type QueryClient, type Updater } from "@tanstack/react-query";
import { api } from "../../lib/api";
import type { DiskEncryption, Settings } from "../../types/settings";

export const settingsKey = ["settings"] as const;

export function useSettings(enabled = true) {
  return useQuery({ queryKey: settingsKey, queryFn: api.settingsGet, enabled });
}

/** The cached settings, for a feature that saves one setting optimistically. */
export const cachedSettings = (qc: QueryClient) => qc.getQueryData<Settings>(settingsKey);
export const setCachedSettings = (qc: QueryClient, next: Updater<Settings | undefined, Settings | undefined>) =>
  qc.setQueryData<Settings>(settingsKey, next);

/** The settings a command fill reads: LHOST, LPORT and the Kali user. */
export const settingsFill = (s: Settings | undefined) => ({
  attackerIp: s?.attackerIp ?? "",
  kaliUser: s?.kaliUser,
  listenerPort: s?.listenerPort ?? "",
});

/** What Raven says about each disk encryption result (RAV-118), in Settings and on the engagement folder row (RAV-108).
 *  Off and unknown warn; nothing is blocked. */
export const DISK_ENCRYPTION: Record<DiskEncryption, { chip: string; warning: string | null }> = {
  on: { chip: "On", warning: null },
  off: {
    chip: "Off",
    warning: "Full-disk encryption is off. Files your tools write to engagement folders aren't protected if this disk is lost or copied.",
  },
  unknown: { chip: "Unknown", warning: "Raven couldn't check whether this disk is encrypted." },
};

/** Whether the disk is encrypted; null while the check runs. */
export function useDiskEncryption(): DiskEncryption | null {
  // A local check: asking again right away would get the same answer.
  const check = useQuery({ queryKey: ["disk-encryption"], queryFn: api.diskEncryption, retry: false });
  // A check that failed outright couldn't tell either.
  return check.isError ? "unknown" : (check.data ?? null);
}
