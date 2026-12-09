import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { registerReads, storeChanged } from "../../lib/storeChange";
import type { Hop, HopInput, InterfaceDismissal, NatReaddress, Segment, Subnet, SubnetInput, Tunnel, TunnelInput } from "../../types/network";

const NO_TUNNELS: Tunnel[] = [];
const NO_HOPS: Hop[] = [];
const NO_DISMISSALS: InterfaceDismissal[] = [];
const NO_SUBNETS: Subnet[] = [];

export const tunnelsKey = (engagementId: string) => ["tunnels", engagementId] as const;
export const hopsKey = (engagementId: string) => ["hops", engagementId] as const;
export const subnetsKey = (engagementId: string) => ["subnets", engagementId] as const;
export const interfaceDismissalsKey = (engagementId: string) => ["interfaceDismissals", engagementId] as const;

registerReads(["tunnels"], ["tunnel"]);
registerReads(["hops"], ["hop"]);
registerReads(["interfaceDismissals"], ["interfaceDismissal"]);
registerReads(["subnets"], ["subnet"]);

/** The engagement's tunnels, for filling commands behind a pivot. */
export function useTunnels(engagementId: string, enabled = true) {
  const query = useQuery({ queryKey: tunnelsKey(engagementId), queryFn: () => api.tunnelsList(engagementId), enabled });
  return { tunnels: query.data ?? NO_TUNNELS, query };
}

/** Host + subnet pairs the user dismissed interface nudges for. */
export function useInterfaceDismissals(engagementId: string) {
  const query = useQuery({
    queryKey: interfaceDismissalsKey(engagementId),
    queryFn: () => api.interfaceDismissalsList(engagementId),
  });
  return { dismissals: query.data ?? NO_DISMISSALS, query };
}

export function useInterfaceDismiss(engagementId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { hostId: string; subnet: string }) => api.interfaceDismiss(engagementId, v.hostId, v.subnet),
    // Returned, so the mutation settles only after the refetch and a dismissed row never flashes back.
    onSuccess: (_r, v) => storeChanged(qc, { entity: "interfaceDismissal", id: `${v.hostId}:${v.subnet}`, change: "created" }),
  });
}

/** The engagement's hops (how access moved between hosts). */
export function useHops(engagementId: string) {
  const query = useQuery({ queryKey: hopsKey(engagementId), queryFn: () => api.hopsList(engagementId) });
  return { hops: query.data ?? NO_HOPS, query };
}

export function useHopMutations(engagementId: string) {
  const qc = useQueryClient();
  const changed = (id: string, change: "created" | "updated" | "deleted") => void storeChanged(qc, { entity: "hop", id, change });
  return {
    create: useMutation({ mutationFn: (input: HopInput) => api.hopCreate(engagementId, input), onSuccess: (h) => changed(h.id, "created") }),
    update: useMutation({ mutationFn: (v: { id: string; input: HopInput }) => api.hopUpdate(v.id, v.input), onSuccess: (_h, v) => changed(v.id, "updated") }),
    remove: useMutation({ mutationFn: (id: string) => api.hopDelete(id), onSuccess: (_r, id) => changed(id, "deleted") }),
  };
}

/** Tunnels feed command filling, which reads them through `useTunnels`. */
export function useTunnelMutations(engagementId: string) {
  const qc = useQueryClient();
  const changed = (id: string, change: "created" | "updated" | "deleted") => void storeChanged(qc, { entity: "tunnel", id, change });
  return {
    create: useMutation({ mutationFn: (input: TunnelInput) => api.tunnelCreate(engagementId, input), onSuccess: (t) => changed(t.id, "created") }),
    update: useMutation({ mutationFn: (v: { id: string; input: TunnelInput }) => api.tunnelUpdate(v.id, v.input), onSuccess: (_t, v) => changed(v.id, "updated") }),
    remove: useMutation({ mutationFn: (id: string) => api.tunnelDelete(id), onSuccess: (_r, id) => changed(id, "deleted") }),
  };
}

/** What the user set on the engagement's subnets: segments and names (design spec §5.2). */
export function useSubnets(engagementId: string) {
  const query = useQuery({ queryKey: subnetsKey(engagementId), queryFn: () => api.subnetsList(engagementId) });
  return { subnets: query.data ?? NO_SUBNETS, query };
}

/**
 * A host's own segment, set by hand (which ends a dismissed suggestion) or its suggestion dismissed (design spec §5.2,
 * Segment suggestions).
 */
export function useHostSegment() {
  const qc = useQueryClient();
  const changed = (id: string) => storeChanged(qc, { entity: "host", id, change: "updated" });
  return {
    set: useMutation({
      mutationFn: (v: { hostId: string; segment: Segment | null }) => api.hostSetSegment(v.hostId, v.segment),
      // Returned, so the mutation settles only after the refetch and the host never flashes back into its suggestion.
      onSuccess: (h) => changed(h.id),
    }),
    dismiss: useMutation({ mutationFn: (hostId: string) => api.hostDismissSegment(hostId), onSuccess: (h) => changed(h.id) }),
  };
}

/** Sets a subnet's segment and name, both at once. Setting or clearing a segment just regroups the map. */
export function useSubnetSet(engagementId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { cidr: string; input: SubnetInput }) => api.subnetSet(engagementId, v.cidr, v.input),
    // Returned, so the mutation settles only after the refetch and a renamed label never flashes back.
    onSuccess: (_s, v) => storeChanged(qc, { entity: "subnet", id: `${engagementId}:${v.cidr}`, change: "updated" }),
  });
}

/** Dismisses the name suggested for a subnet from AD sites and subnets (design spec §5.2, source 4). */
export function useSubnetDismissName(engagementId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cidr: string) => api.subnetDismissName(engagementId, cidr),
    // Returned, so the mutation settles only after the refetch and the dismissed name never flashes back.
    onSuccess: (_s, cidr) => storeChanged(qc, { entity: "subnet", id: `${engagementId}:${cidr}`, change: "updated" }),
  });
}

/**
 * Accepts a NAT suggestion (design spec §5.2, source 3): the subnet in the DMZ, and each host at its private address
 * with the public one as its published address, all as one change.
 */
export function useNatAccept(engagementId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { cidr: string; name: string | null; hosts: NatReaddress[] }) => api.natAccept(engagementId, v.cidr, v.name, v.hosts),
    // Returned, so the mutation settles only after both refetches and the hosts never flash back to their public IPs.
    onSuccess: (_s, v) =>
      storeChanged(
        qc,
        { entity: "subnet", id: `${engagementId}:${v.cidr}`, change: "updated" },
        ...v.hosts.map((h) => ({ entity: "host" as const, id: h.hostId, change: "updated" as const })),
      ),
  });
}
