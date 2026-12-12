import { CornersOut, Minus, Plus } from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { NODE_W, layoutMap, pathBack, type MapEdge, type NodeSize } from "../../../engines/network/map";
import { SEGMENT_SHORT } from "../../../engines/network/segments";
import { buildPath } from "../../../engines/network/path";
import { suggestSegments } from "../../../engines/network/suggest";
import { centreOn, fitView, zoomLabel, type Size, type View } from "../../../engines/network/view";
import { SHORTCUTS } from "../../../lib/shortcuts";
import type { Host } from "../../../types/host";
import { SEGMENTS, type Hop, type Segment, type Tunnel } from "../../../types/network";
import { Button, IconButton, KeyText, labelClass, queryState, Tooltip, usePageShortcuts, type Hint } from "../../../ui/index";
import { prefersReducedMotion } from "../../../ui/motion";
import { useEngagement } from "../../engagements/queries";
import { useHosts } from "../../hosts/queries";
import { useLog } from "../../log/queries";
import { useEngagementServices } from "../../services/queries";
import { useSettings } from "../../settings/queries";
import { HopForm } from "../HopForm/HopForm";
import { HostNode, KaliNode, type NodeContext } from "../MapNode/MapNode";
import { MapZone, SegmentBox, type OnSuggestion } from "../MapZone/MapZone";
import { useHops, useHostSegment, useNatAccept, useSubnetDismissName, useSubnetSet, useSubnets, useTunnels } from "../queries";
import { TunnelForm } from "../TunnelForm/TunnelForm";
import { useMapViewStore } from "../useMapViewStore";
import { useMapControls } from "./useMapControls";
import "./NetworkSection.scss";

/** How long an arrival's node keeps its accent outline. */
const FOCUS_MS = 2000;
/** The dot grid's step, in map px. */
const GRID = 24;
/** Kali's height before it is measured: head, IP. */
const KALI_H = 64;
/** Before the pane is measured (and in tests, which have no layout). */
const IDENTITY: View = { scale: 1, x: 0, y: 0 };

/** The map's keys, in the Shortcuts popover's page group. */
const HINTS: Hint[] = [
  { keys: SHORTCUTS.zoomIn, label: "zoom in", priority: 1 },
  { keys: SHORTCUTS.zoomOut, label: "zoom out", priority: 1 },
  { keys: SHORTCUTS.zoomReset, label: "zoom to 100%", priority: 1 },
  { keys: SHORTCUTS.zoomToFit, label: "zoom to fit", priority: 1 },
  { keys: "↑ ↓ ← →", label: "pan the focused map", priority: 1 },
  { keys: "Space", label: "drag to pan", priority: 1 },
];

type Dialog =
  | { kind: "hop"; hop?: Hop; toHostId?: string }
  | { kind: "tunnel"; tunnel?: Tunnel; viaHostId?: string };

/** The pane and its size, kept current as it resizes; the size is undefined until measured (and in tests, which have no
 *  layout). */
function usePaneSize() {
  const [size, setSize] = useState<Size>();
  const [el, setEl] = useState<HTMLElement | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    setEl(el);
    if (!el) return;
    const set = (width: number, height: number) => {
      if (width > 0 && height > 0) setSize((s) => (s && s.width === width && s.height === height ? s : { width, height }));
    };
    const r = el.getBoundingClientRect();
    set(r.width, r.height);
    const ro = new ResizeObserver(([e]) => set(e.contentRect.width, e.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size, el] as const;
}

/** A node's size as drawn: its height, and each tunnel chip's middle from its top. */
function measure(el: HTMLElement): NodeSize {
  const chipY: Record<string, number> = {};
  for (const chip of el.querySelectorAll<HTMLElement>("[data-tunnel-chip]")) {
    chipY[chip.dataset.tunnelChip!] = chip.offsetTop + chip.offsetHeight / 2;
  }
  return { height: el.offsetHeight, chipY };
}

const sameSize = (a: NodeSize | undefined, b: NodeSize) =>
  !!a && a.height === b.height && Object.keys(b.chipY).every((k) => a.chipY[k] === b.chipY[k]) && Object.keys(a.chipY).length === Object.keys(b.chipY).length;

/**
 * Network (design §5.2): one map of every host in its subnet zone, Kali at the left, hops and tunnels as edges. The
 * layout is automatic (engines/network/map.ts). The map pans and zooms (useMapControls); the first open fits, and after
 * that the view is kept per engagement.
 */
export function NetworkSection() {
  const { id = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const hostsQ = useHosts(id);
  const { tunnels, query: tunnelsQ } = useTunnels(id);
  const { hops, query: hopsQ } = useHops(id);
  const { subnets, query: subnetsQ } = useSubnets(id);
  const setSubnet = useSubnetSet(id);
  const natAccept = useNatAccept(id);
  const dismissName = useSubnetDismissName(id);
  // Logged interface output, for the NAT suggestions; the map draws without it while it loads.
  const log = useLog(id);
  const { services } = useEngagementServices(id);
  const domain = useEngagement(id).data?.domain ?? "";
  const hostSegment = useHostSegment();
  const settings = useSettings();
  const [dialog, setDialog] = useState<Dialog>();
  const [paneRef, pane, paneEl] = usePaneSize();
  usePageShortcuts("Network", HINTS);
  const [hovered, setHovered] = useState<string>();

  // A link in (a checklist chip, the Stuck view) arrives with the host to focus. Each arrival is a fresh request; the
  // state is cleared so back/forward does not repeat it.
  const arrived = (location.state as { hostId?: string } | null)?.hostId;
  const [seenKey, setSeenKey] = useState<string>();
  const [focus, setFocus] = useState<{ hostId: string; n: number }>();
  if (arrived && location.key !== seenKey) {
    setSeenKey(location.key);
    setFocus({ hostId: arrived, n: (focus?.n ?? 0) + 1 });
  }
  useEffect(() => {
    if (arrived) void navigate(location.pathname, { replace: true, state: null });
  }, [arrived, location.pathname, navigate]);
  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => setFocus(undefined), FOCUS_MS);
    return () => clearTimeout(t);
  }, [focus]);

  // Node sizes as drawn, kept current by one ResizeObserver over every node (it reports before paint); the layout reruns
  // when one changes.
  const [sizes, setSizes] = useState<Record<string, NodeSize>>({});
  const [kaliH, setKaliH] = useState(KALI_H);
  const [observer] = useState(() =>
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver((entries) => {
        const seen: [string, NodeSize][] = [];
        for (const { target } of entries) {
          const el = target as HTMLElement;
          const s = measure(el);
          if (s.height <= 0) continue;
          if (el.dataset.hostNode) seen.push([el.dataset.hostNode, s]);
          else setKaliH(s.height);
        }
        if (seen.length > 0) {
          setSizes((prev) => {
            const changed = seen.filter(([hostId, s]) => !sameSize(prev[hostId], s));
            return changed.length === 0 ? prev : { ...prev, ...Object.fromEntries(changed) };
          });
        }
      }),
  );
  useEffect(() => () => observer?.disconnect(), [observer]);
  const observe = useCallback((el: HTMLDivElement | null) => {
    if (!el || !observer) return;
    observer.observe(el);
    return () => observer.unobserve(el);
  }, [observer]);

  const hosts = hostsQ.data;
  const path = useMemo(() => (hosts ? buildPath(hosts, hops) : undefined), [hosts, hops]);
  // DMZ and Internal as the path, NAT and AD suggest them, drawn where Accept would put them, and names as AD suggests
  // them (design spec §5.2). The hosts' hostnames, AD set and services join their evidence as hints.
  const entries = log.data;
  const suggestions = useMemo(
    () => (hosts ? suggestSegments({ hosts, hops, tunnels, subnets, entries, services, domain }) : []),
    [hosts, hops, tunnels, subnets, entries, services, domain],
  );
  const map = useMemo(
    () => (hosts && path ? layoutMap({ hosts, tunnels, path, subnets, suggestions, size: (h) => sizes[h], kaliHeight: kaliH }) : undefined),
    [hosts, tunnels, path, subnets, suggestions, sizes, kaliH],
  );

  // The view: kept per engagement once moved; until then the map fits the pane.
  const stored = useMapViewStore((s) => s.byEngagement[id]);
  const [easing, setEasing] = useState(false);
  const still = prefersReducedMotion();
  const fitted = map && pane ? fitView({ width: map.width, height: map.height }, pane) : undefined;
  const view = stored ?? fitted ?? IDENTITY;
  const controls = useMapControls({
    pane: paneEl,
    size: pane,
    view,
    on: !!map && !!hosts && hosts.length > 0,
    onView: (next, ease) => {
      useMapViewStore.getState().set(id, next);
      setEasing(ease && !still);
    },
    fitView: () => fitted,
  });

  // A link in pans its host's node to the centre once, when the map, the pane and that node are measured: centring an
  // unmeasured node would centre its top edge, and the view is kept.
  const centred = useRef<typeof focus>(undefined);
  useEffect(() => {
    if (!focus || focus === centred.current || !map || !pane) return;
    const target = map.nodes.find((n) => n.host.id === focus.hostId);
    const height = sizes[focus.hostId]?.height;
    if (target && height === undefined) return;
    centred.current = focus;
    if (target && height !== undefined) controls.setView(centreOn(view, { x: target.x + NODE_W / 2, y: target.y + height / 2 }, pane));
  }, [focus, map, pane, view, sizes, controls]);

  const state = queryState([hostsQ, tunnelsQ, hopsQ, subnetsQ, settings], "the network");
  if (state || !map || !hosts || !tunnelsQ.data || !settings.data) return state;

  const attackerIp = settings.data.attackerIp.trim();
  const byId = new Map(hosts.map((h) => [h.id, h]));
  const lit = hovered ? pathBack(map, hovered) : undefined;
  // The segments on the map, in trust order, for the legend; Kali is "you" in the Public network.
  const onMap = new Set<Segment>([...map.segments.map((b) => b.segment), ...map.zones.flatMap((z) => (z.segment ? [z.segment] : []))]);
  const shown = SEGMENTS.filter((seg) => onMap.has(seg));

  // Accept sets what the suggestion carries, its segment and its name (AD), in one change, keeping the subnet's own
  // where it carries none. Dismiss keeps the subnet (its segment `none`) or the host out of every segment until one is
  // set by hand, and keeps a suggested name from coming back; a suggested name alone sets no segment. A part can hold
  // several suggested hosts: each one. NAT's Accept also moves its hosts to their private addresses, in the same
  // change. NAT's Dismiss also dismisses each pivot whose own DMZ suggestion from the path it replaced, so that one
  // doesn't come back in its place.
  const accept: OnSuggestion = (list, zone) => {
    for (const s of list) {
      const name = s.name ?? zone.name;
      if (s.readdress) natAccept.mutate({ cidr: s.cidr, name, hosts: s.readdress });
      else if (s.hostId) hostSegment.set.mutate({ hostId: s.hostId, segment: s.segment });
      else setSubnet.mutate({ cidr: s.cidr, input: { segment: s.segment ?? zone.own, name } });
    }
  };
  const dismiss: OnSuggestion = (list, zone) => {
    for (const s of list) {
      if (s.hostId) hostSegment.dismiss.mutate(s.hostId);
      else if (s.segment) setSubnet.mutate({ cidr: s.cidr, input: { segment: "none", name: zone.name } });
      if (s.name) dismissName.mutate(s.cidr);
      for (const hostId of s.replaces ?? []) hostSegment.dismiss.mutate(hostId);
    }
  };

  const ctx: NodeContext = {
    engagementId: id,
    tunnelsVia: (hostId) => tunnels.filter((t) => t.viaHostId === hostId),
    onEditHop: (hop) => setDialog({ kind: "hop", hop }),
    onAddHop: (host: Host) => setDialog({ kind: "hop", toHostId: host.id }),
    onEditTunnel: (tunnel) => setDialog({ kind: "tunnel", tunnel }),
    onNeedsTunnel: (host: Host) => setDialog({ kind: "tunnel", viaHostId: host.id }),
  };

  return (
    <section
      aria-label="Network"
      ref={paneRef}
      className="network-map"
      data-easing={easing || undefined}
      style={{
        "--grid-step": `${GRID * view.scale}px`,
        "--grid-x": `${view.x}px`,
        "--grid-y": `${view.y}px`,
      } as CSSProperties}
    >
      {hosts.length === 0 ? (
        // No hosts: Kali alone, centred, and how the first hop arrives.
        <div className="network-map__empty">
          <KaliNode ref={observe} attackerIp={attackerIp} />
          <p className="network-map__empty-text">Your first foothold records your first hop.</p>
        </div>
      ) : (
        // The map itself: it takes the drag and, focused, the arrow keys; the world moves inside it.
        <div
          role="group"
          aria-label="Network map"
          aria-roledescription="map"
          tabIndex={0}
          className="network-map__viewport"
          data-map-viewport=""
          data-space={controls.spaceHeld || undefined}
          data-panning={controls.panning || undefined}
          {...controls.viewport}
        >
          <div
            className="network-map__world"
            data-audit-allow="small-target"
            data-audit-reason="Design spec §5.2: the map scales its nodes to fit and to zoom, and a node draws its name and via lines 20 and 18px tall, 4 apart"
            style={{ width: map.width, height: map.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          >
            {map.segments.map((b) => <SegmentBox key={b.segment} box={b} />)}
            {map.zones.map((z) => (
              <MapZone
                key={z.id}
                zone={z}
                pivot={z.via ? byId.get(z.via.pivotId) : undefined}
                onSet={(cidr, input) => setSubnet.mutate({ cidr, input })}
                onAccept={accept}
                onDismiss={dismiss}
              />
            ))}
            <svg className="network-map__edges" width={map.width} height={map.height} aria-hidden>
              {map.edges.map((e) => <Edge key={e.id} edge={e} lit={lit} still={still} />)}
            </svg>
            <KaliNode ref={observe} attackerIp={attackerIp} you={onMap.has("public")} style={{ left: map.kali.x, top: map.kali.y }} />
            {map.nodes.map((n) => (
              <HostNode
                key={n.host.id}
                ref={observe}
                host={n.host}
                node={n.node}
                ctx={ctx}
                style={{ left: n.x, top: n.y }}
                focused={focus?.hostId === n.host.id}
                onHover={setHovered}
              />
            ))}
          </div>
        </div>
      )}

      <header className="network-map__top">
        <h3 className={labelClass}>Network</h3>
        <Button onClick={() => setDialog({ kind: "hop" })}>Add hop</Button>
        <Button onClick={() => setDialog({ kind: "tunnel" })}>Add tunnel</Button>
      </header>

      <ul aria-label="Legend" className="network-map__legend">
        <LegendItem kind="hop">Hop</LegendItem>
        <LegendItem kind="unrecorded">Hop not recorded</LegendItem>
        <LegendItem kind="tunnel">Tunnel</LegendItem>
        {shown.length > 0 && <li aria-hidden className="network-map__legend-rule" />}
        {shown.map((seg) => (
          <li key={seg} className="network-map__legend-item">
            <span aria-hidden data-segment={seg} className="network-map__swatch" />
            {SEGMENT_SHORT[seg]}
          </li>
        ))}
      </ul>

      {hosts.length > 0 && (
        <div role="toolbar" aria-label="Zoom" className="network-map__zoom">
          <IconButton icon={Minus} label="Zoom out" shortcut={SHORTCUTS.zoomOut} onClick={() => controls.zoomStep(-1)} />
          <Tooltip content={<><span>Zoom to 100%</span><span className="tooltip__key"><KeyText keys={SHORTCUTS.zoomReset} /></span></>}>
            <Button size="sm" aria-label={`Zoom to 100% (now ${zoomLabel(view.scale)})`} className="network-map__level" onClick={() => controls.zoomTo(1)}>
              {zoomLabel(view.scale)}
            </Button>
          </Tooltip>
          <IconButton icon={Plus} label="Zoom in" shortcut={SHORTCUTS.zoomIn} onClick={() => controls.zoomStep(1)} />
          <span aria-hidden className="network-map__zoom-rule" />
          <IconButton icon={CornersOut} label="Zoom to fit" shortcut={SHORTCUTS.zoomToFit} className="network-map__fit" onClick={controls.fit} />
        </div>
      )}

      {dialog?.kind === "hop" && (
        <HopForm engagementId={id} hosts={hosts} hop={dialog.hop} toHostId={dialog.toHostId} onClose={() => setDialog(undefined)} />
      )}
      {dialog?.kind === "tunnel" && (
        <TunnelForm
          engagementId={id}
          hosts={hosts}
          tunnel={dialog.tunnel}
          initial={dialog.viaHostId ? { viaHostId: dialog.viaHostId } : undefined}
          onClose={() => setDialog(undefined)}
        />
      )}
    </section>
  );
}

/**
 * One edge. A tunnel that is up carries a dot along it every 2.4s (none with reduced motion); down, it is warn. While
 * a node is hovered, the edges on its way back to Kali light up and the rest fade.
 */
function Edge({ edge, lit, still }: { edge: MapEdge; lit: Set<string> | undefined; still: boolean }) {
  const state = lit ? (lit.has(edge.id) ? "lit" : "faded") : undefined;
  return (
    <g data-edge={edge.id} data-state={state}>
      <path className={`network-map__edge network-map__edge--${edge.kind}`} data-status={edge.status} d={edge.d} />
      {edge.kind === "tunnel" && edge.status === "up" && !still && (
        <circle className="network-map__pulse" r={2.5}>
          <animateMotion dur="2.4s" repeatCount="indefinite" path={edge.d} />
        </circle>
      )}
    </g>
  );
}

/** A legend entry: the edge's 24px line sample, then its name. */
function LegendItem({ kind, children }: { kind: MapEdge["kind"]; children: string }) {
  return (
    <li className="network-map__legend-item">
      <svg width="24" height="8" aria-hidden>
        <path className={`network-map__edge network-map__edge--${kind}`} d="M0,4 H24" />
      </svg>
      {children}
    </li>
  );
}
