/** A network segment (design spec §5.2), in trust order: Public, DMZ, Internal. */
export const SEGMENTS = ["public", "dmz", "internal"] as const;
export type Segment = (typeof SEGMENTS)[number];
/** A subnet's stored segment: one of the three, or `none`, which clears what a wider range would give it. */
export type SubnetSegment = Segment | "none";

/** Mirrors the Rust `Subnet`: what the user set on one subnet of the map. A subnet with none of it has no row. */
export interface Subnet {
  engagementId: string;
  /** As the map draws it: the tunnel subnet that holds a host, else its /24. */
  cidr: string;
  segment: SubnetSegment | null;
  /** The subnet's name ("Servers"); null when unnamed. */
  name: string | null;
  /** When the name suggested from AD sites and subnets was dismissed (Unix ms); null when it wasn't, or a name has
   *  been set since. */
  nameDismissedAt: number | null;
  updatedAt: number;
}

/** Mirrors the Rust `SubnetInput`: both set at once; null or blank clears either. */
export interface SubnetInput {
  segment: SubnetSegment | null;
  name: string | null;
}

/** Mirrors the Rust `NatReaddress`: a host a NAT suggestion's Accept moves to its private address (`ip`), with the
 *  public one it was reached on as its published address. */
export interface NatReaddress {
  hostId: string;
  ip: string;
  publishedIp: string;
}

export type TunnelKind = "ligolo" | "chisel" | "ssh" | "socks" | "other";
export type TunnelStatus = "up" | "down";

/** Mirrors the Rust `Tunnel`. Timestamps are Unix milliseconds. */
export interface Tunnel {
  id: string;
  engagementId: string;
  kind: TunnelKind;
  viaHostId: string;
  subnets: string[];
  callbackIp: string;
  status: TunnelStatus;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Mirrors the Rust `TunnelInput` (create and full update). */
export interface TunnelInput {
  kind: TunnelKind;
  viaHostId: string;
  subnets?: string[];
  /** Blank or a single IPv4 address. */
  callbackIp?: string;
  status: TunnelStatus;
  notes?: string | null;
}

/** Mirrors the Rust `Hop`. `fromHostId` null = initial access. */
export interface Hop {
  id: string;
  engagementId: string;
  fromHostId: string | null;
  toHostId: string;
  via: string;
  logEntryId: string | null;
  at: number;
  updatedAt: number;
}

/** Mirrors the Rust `HopInput` (create and full update). `at` defaults to now on create. */
export interface HopInput {
  fromHostId?: string | null;
  toHostId: string;
  via: string;
  logEntryId?: string | null;
  at?: number;
}

/** Mirrors the Rust `InterfaceDismissal`: a subnet suggestion the user waved away for one host. */
export interface InterfaceDismissal {
  engagementId: string;
  hostId: string;
  subnet: string;
  createdAt: number;
}
