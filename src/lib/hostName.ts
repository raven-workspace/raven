import type { Host } from "../types/host";

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The first DNS label of a host name; IPs and single labels come back unchanged. */
export function shortHostName(name: string): string {
  if (IPV4.test(name) || name.includes(":")) return name;
  const label = name.split(".")[0];
  return label ? label : name;
}

/**
 * A host by its short name, as the Explorer, the Target picker's button and the editor tabs name it ("forge", not
 * "forge.lab.local"): its IP, else its id, when it has no name. The Target picker's list keeps the full name.
 */
export const shortHostLabel = (h: Host): string => shortHostName(h.name) || h.ip || h.id;

/** A host as a label: its name, else its IP, else its id; "removed host" once it is gone. */
export const hostLabel = (h: Host | undefined): string => (h ? h.name || h.ip || h.id : "removed host");
