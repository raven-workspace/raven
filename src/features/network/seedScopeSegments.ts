import type { QueryClient } from "@tanstack/react-query";
import { scopeSegments } from "../../engines/network/segments";
import { api } from "../../lib/api";
import { storeChanged } from "../../lib/storeChange";

/**
 * The scope's segment labels, written once (design spec §5.2; owner, 2026-12-04): on an engagement's save, each
 * labelled range sets its subnet's segment, unless the subnet already has one, so a segment changed later from the
 * subnet's menu stays. A subnet's name is kept.
 */
export async function seedScopeSegments(qc: QueryClient, engagementId: string, scopeText: string): Promise<void> {
  const labels = scopeSegments(scopeText);
  if (labels.length === 0) return;
  const current = new Map((await api.subnetsList(engagementId)).map((s) => [s.cidr, s]));
  const wrote: string[] = [];
  for (const { cidr, segment } of labels) {
    const row = current.get(cidr);
    if (row?.segment) continue;
    await api.subnetSet(engagementId, cidr, { segment, name: row?.name ?? null });
    wrote.push(cidr);
  }
  if (wrote.length > 0) await storeChanged(qc, ...wrote.map((cidr) => ({ entity: "subnet" as const, id: `${engagementId}:${cidr}`, change: "updated" as const })));
}
