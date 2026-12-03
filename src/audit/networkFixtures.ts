import type { Host } from "../types/host";
import type { Hop, Tunnel } from "../types/network";
import { AUDIT_IDS, AUDIT_NOW } from "./fixtures";

/*
 * The exam sim as the "Network" artboard draws it (design §5.2), served in place of the exam engagement's own hosts,
 * hops and tunnels when the audit opens with `?network=exam-sim`: three standalones on the exam subnet, and an AD set
 * whose one external host (dual-homed, Ligolo up) leads to an internal subnet listed up front. The names and
 * addresses are the artboard's own synthetic ones, kept so the screenshot compares like for like; 10.10.11.x and
 * 172.16.20.x are lab-style ranges, not documentation ranges. Only the callback, 192.0.2.10, is a documentation address.
 */

const E = AUDIT_IDS.examEngagement;
const MIN = 60_000;
const ago = (min: number) => AUDIT_NOW - min * MIN;

const host = (id: string, name: string, ip: string, over: Partial<Host> = {}): Host => ({
  id, engagementId: E, name, ip, os: "linux", boardColumn: "information-gathering", boardManual: false, access: "none",
  createdAt: ago(240), updatedAt: ago(60), dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, ...over,
});

const hosts: Host[] = [
  host("h-net-forge", "forge", "10.10.11.42", { boardColumn: "privilege-escalation", access: "user" }),
  host("h-net-web02", "web02", "10.10.11.51", { boardColumn: "initial-foothold", access: "user" }),
  host("h-net-db01", "db01", "10.10.11.60"),
  host("h-net-sql", "sql-reporting-prod-replica-02", "10.10.11.75", { os: "windows", dualHomed: true, adSet: true, adSetEffective: true }),
  host("h-net-dc01", "dc01", "172.16.20.10", { os: "windows", adSet: true, adSetEffective: true }),
  host("h-net-app02", "app02", "172.16.20.12", { os: "windows", adSet: true, adSetEffective: true }),
];

const hop = (id: string, to: string, via: string, min: number): Hop => ({
  id, engagementId: E, fromHostId: null, toHostId: to, via, logEntryId: null, at: ago(min), updatedAt: ago(min),
});

const hops: Hop[] = [
  hop("hp-net-1", "h-net-web02", "plugin upload, shell as www-data", 150),
  hop("hp-net-2", "h-net-forge", "SSRF, then a reverse shell", 120),
  hop("hp-net-3", "h-net-sql", "WinRM as reporting", 90),
];

const tunnels: Tunnel[] = [
  {
    id: "t-net-ligolo", engagementId: E, kind: "ligolo", viaHostId: "h-net-sql", subnets: ["172.16.20.0/24"], callbackIp: "192.0.2.10",
    status: "up", notes: null, createdAt: ago(80), updatedAt: ago(80),
  },
];

/** `db` with the exam engagement's hosts, hops and tunnels swapped for the artboard's network. */
export function withExamSimNetwork<T extends { hosts: Host[]; hops: Hop[]; tunnels: Tunnel[] }>(db: T): T {
  const other = <X extends { engagementId: string }>(xs: X[]) => xs.filter((x) => x.engagementId !== E);
  return { ...db, hosts: [...other(db.hosts), ...hosts], hops: [...other(db.hops), ...hops], tunnels: [...other(db.tunnels), ...tunnels] };
}
