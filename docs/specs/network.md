# Raven: Network section (tunnels and hops) — design

> **Kept current** (written 2026-11-11; last brought up to date 2026-12-06). This spec records why the feature was built this way, and it describes what the app does now. When a merge changes behaviour it describes, the spec is updated through an owner-approved issue.

Shaped 2026-11-11 with the owner (impeccable `shape`). Confirmed.

## Problem

Tunnels and hops are listed and edited only at the very bottom of the Engagement checklist. You can go a whole engagement without discovering them. Two moments matter to the owner:

1. **"How did I get here?"** Get your bearings on the attack path (Kali → A → B) mid-engagement and before reporting.
2. **The dual-homed nudge.** Right after owning a host that can reach a subnet you can't reach yet, Raven says it needs a tunnel.

Not wanted: a status-strip tunnel chip ("is it still up?" was not a real moment).

## Job and audience

The owner, mid-engagement, often in a time-limited exam, with ADHD/autism: an orientation glance, zero friction. Mode: Operate.

## Section

- **Network** is a rail item and one of the engagement's six sections, between Findings and Engagement checklist: Board 1 · Log 2 · Credentials 3 · Findings 4 · **Network 5** · Engagement checklist 6. It opens as an editor tab, like every rail item.
- The Tunnels and Hops panels left the Engagement checklist. The Lateral movement goals (pivot setup commands per dual-homed host) stay there; a one-line link points to Network.

## The map

The first version drew the attack path as a tree, Kali at the root and hosts in columns by hop depth, with unreached hosts in a "Not reached" tray. It became one map of every host in its subnet (design hand-off §5.2), so the path and the network's shape read together.

- **Zones.** Every host sits in its subnet's zone: the tunnel subnet that holds its IP (the narrowest, then the oldest tunnel's), else its IP's /24. Every tunnel subnet is a zone even before any host is in it. Kali sits left of the zones. The zones run left to right in the order they were first reached, a tunnel's zone after its pivot's.
- **Inside a zone,** reached hosts sit in columns by hop depth. A host with no hop yet sits in the next free cell, saying "No hop yet" with **Add hop**.
- **Hops** are the edges, and each node says how it was reached (`via` creds, exploit, share…) as a button that edits the hop; deletion lives in that dialog. A host placed without a hop says "not recorded", with a dashed edge.
- **Tunnels** are chips on their pivot host (kind, first subnet, up or down; down in warn) and edges into the zone they reach. Clicking a chip edits the tunnel; deletion lives in that dialog. A tunnel that's up carries a moving dot along its edge, except with reduced motion.
- **Dual-homed hosts with no tunnel through them** carry a "Needs tunnel" marker that opens Add tunnel prefilled with that host.
- Hovering a node lights its way back to Kali and fades the other edges. Clicking a host name opens the host page.
- **Segments.** Subnets are grouped into Public, DMZ and Internal boxes, in that order, with a legend. A subnet outside the private and special ranges is Public without asking. DMZ and Internal are set from the subnet's menu (which also renames it), from labels in the engagement's scope (`10.0.10.0/24 # internal`, written once when the engagement is saved), or by accepting a suggestion. A single host can be set to a segment of its own and leaves its subnet's box for that one.
- **Segment suggestions.** No address says whether a private subnet is DMZ or Internal, so Raven only suggests them, from the attack path: a subnet that answers only through a pivot is suggested Internal, and the pivot that is its only way in, reachable from Kali and dual-homed into it, is suggested DMZ on its own. A suggestion shows as "Suggested: <segment>" with a short reason (its tooltip lists the evidence), **Accept** and **Dismiss**. Dismissing keeps the subnet or host out of every segment until one is set by hand.
- **Published address.** A host can have a published (NAT) address, shown faintly after its IP. Nothing in the app sets it yet.
- **Pan and zoom.** The map pans and zooms, as Figma and FigJam do: dragging empty map, Space + drag, two-finger scroll or the wheel, and the arrow keys while the map has focus pan it; pinch and ⌘ + scroll zoom around the pointer, and the zoom buttons, ⌘= and ⌘− step from 25% to 200% (⌘0 for 100%, ⇧1 to fit). The first open fits the map (never past 100%); after that the view is kept per engagement. The map never switches to a list: narrow panes pan.
- Header actions: Add hop, Add tunnel. Hops are still also created from the foothold tick on the host checklist.
- **Empty:** Kali alone plus "Your first foothold records your first hop."
- **Ranges:** exam ≈ 6 hosts; PEN-200 challenge labs 15–20 hosts and 2–3 tunnels.
- **Anti-goals:** a network-diagram-tool look, any new dependency.

## Dual-homed nudge: detect, then ask

- When a host's logged command output contains interface listings (`ip a`, `ifconfig`, `ipconfig`), Raven reads its IPv4 interfaces.
- **Always ignored:** loopback (127.0.0.0/8, `lo`), link-local (169.254.0.0/16), 0.0.0.0, all IPv6.
- **Virtual** (`docker*`, `br-*`, `veth*`, `virbr*`, `vmnet*`, `vboxnet*`, `lxcbr*`, `lxdbr*`, `podman*`, `cni*`, `flannel*`, `cali*`, `tun*`, `tap*`, `wg*`, `tailscale*`, `zt*`, Windows adapters named vEthernet / VMware / VirtualBox / Hyper-V / Loopback / Bluetooth): never nudge; shown as one quiet line on the host: "Also seen: docker0 172.17.0.1/16 (virtual)".
- **No nudge** for the subnet the host is reached on (contains the host's IP), for subnets an existing tunnel covers, or for dismissed host+subnet pairs. No host IP → no nudges.
- Everything else: on the host page, "eth1 172.16.5.10/24 reaches 172.16.5.0/24." with **Mark dual-homed and add tunnel** (just **Add tunnel** if already dual-homed). Accepting marks the host dual-homed and opens the tunnel form prefilled (via this host, that subnet). Dismissing is remembered per host + subnet.
- The manual dual-homed toggle in the host dialog stays.

## Links in

- The "via tunnel on X" chip on checklist steps links to Network, focused on X.
- The stuck view's "dual-homed, no tunnel recorded" line links to Network, focused on that host.

## Out of scope

Report figure of the path (phase 3). Changes to command filling through tunnels. Status-strip chip.
