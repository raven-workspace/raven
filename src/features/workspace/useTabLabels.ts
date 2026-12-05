import type { TabPage } from "../../engines/tabs";
import { shortHostLabel } from "../../lib/hostName";
import { useEngagement } from "../engagements/queries";
import { SECTIONS } from "../engagements/sections/sections";
import { useFindings } from "../findings/queries";
import { useHosts } from "../hosts/queries";

const REFERENCE_LABELS = { arsenal: "Arsenal", manual: "Manual", payloads: "Payloads" } as const;

/**
 * Each tab's label, read from the vault (never from storage): the host's short name as the Explorer gives it, "Notes: "
 * and that name (or the engagement's), "Log: " and a host's name, the finding's title, the section's name. Until the vault answers, the kind of
 * page stands in.
 */
export function useTabLabels(engagementId: string) {
  const engagement = useEngagement(engagementId).data;
  const hosts = useHosts(engagementId);
  const findings = useFindings(engagementId);
  const hostName = (id: string) => {
    const host = hosts.data?.find((h) => h.id === id);
    return host && shortHostLabel(host);
  };
  const label = (page: TabPage | null): string => {
    if (!page) return "Page";
    switch (page.kind) {
      case "section":
        return SECTIONS.find((s) => s.id === page.section)?.label ?? "Board";
      case "host":
        return hostName(page.hostId) ?? "Host";
      case "log": {
        const name = hostName(page.hostId);
        return name ? `Log: ${name}` : "Log";
      }
      case "notes": {
        const name = page.hostId ? hostName(page.hostId) : engagement?.name;
        return name ? `Notes: ${name}` : "Notes";
      }
      case "finding":
        return findings.data?.find((f) => f.id === page.findingId)?.title ?? "Finding";
      case "reference":
        return REFERENCE_LABELS[page.page];
      case "new-finding":
        return "New finding";
      case "log-entry":
        return "New log entry";
    }
  };
  return { label, hosts, findings };
}
