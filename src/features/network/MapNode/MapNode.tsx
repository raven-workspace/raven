import type { CSSProperties, Ref } from "react";
import { Link } from "react-router";
import type { PathNode } from "../../../engines/network/path";
import type { Host } from "../../../types/host";
import type { Hop, Tunnel } from "../../../types/network";
import { BrandIcon, Chip, ChipSet, Tooltip } from "../../../ui/index";
import { HostGlyph } from "../../hosts/HostGlyph/HostGlyph";
import { tunnelKindLabel } from "../TunnelForm/TunnelForm";
import "./MapNode.scss";

/** What every node needs: where links go, the tunnels it pivots, and what its controls open. */
export interface NodeContext {
  engagementId: string;
  tunnelsVia: (hostId: string) => Tunnel[];
  onEditHop: (hop: Hop) => void;
  onAddHop: (host: Host) => void;
  onEditTunnel: (tunnel: Tunnel) => void;
  onNeedsTunnel: (host: Host) => void;
}

/**
 * A tunnel through this host: kind, first subnet (`+n` for the rest) and up/down in one chip that edits it. Down is
 * warn. Every subnet and the callback IP are in the tooltip.
 */
function TunnelChip({ tunnel, onEdit }: { tunnel: Tunnel; onEdit: () => void }) {
  const kind = tunnelKindLabel(tunnel.kind);
  const subnets = tunnel.subnets.join(", ");
  const [first, ...rest] = tunnel.subnets;
  return (
    <Tooltip
      content={
        <span className="map-node__tip">
          <span>Edit tunnel</span>
          {first && <span className="map-node__tip-detail map-node__tip-detail--mono">{subnets}</span>}
          {tunnel.callbackIp && <span className="map-node__tip-detail">Callback {tunnel.callbackIp}</span>}
        </span>
      }
    >
      <button
        type="button"
        data-tunnel-chip={tunnel.id}
        aria-label={`${kind} tunnel to ${subnets || "no subnets"}, ${tunnel.status}`}
        onClick={onEdit}
        className="map-node__chip-button map-node__chip-button--tunnel"
      >
        <Chip variant={tunnel.status === "down" ? "warn" : "default"} className="map-node__chip map-node__tunnel-chip">
          <span>{kind}</span>
          {first && <span aria-hidden className="map-node__tunnel-rule" />}
          {first && <span className="map-node__tunnel-subnet">{first}</span>}
          {rest.length > 0 && <span className="map-node__tunnel-more">+{rest.length}</span>}
          <span aria-hidden className="map-node__tunnel-rule" />
          <span>{tunnel.status}</span>
        </Chip>
      </button>
    </Tooltip>
  );
}

/** Longest `via` sure to show whole in a node's two lines; a longer one may clamp, so the tooltip repeats it. */
const VIA_CH = 40;

/**
 * How the host was reached, under its IP: `via {how}` as a text button that edits the hop; `not recorded` when it is
 * placed without one; and with no hop at all, "No hop yet · Add hop", a button that opens Add hop for this host.
 */
function ViaLine({ host, node, ctx }: { host: Host; node: PathNode | null; ctx: NodeContext }) {
  if (!node) {
    return (
      <button type="button" onClick={() => ctx.onAddHop(host)} className="map-node__add-hop">
        <span className="map-node__add-hop-none">No hop yet</span>
        <span aria-hidden className="map-node__add-hop-none">·</span>
        <span className="map-node__add-hop-act">Add hop</span>
      </button>
    );
  }
  if (!node.hop) return <span className="map-node__no-hop">not recorded</span>;
  const hop = node.hop;
  const also = node.alsoVia.map((h) => h.via).join(", ");
  return (
    <Tooltip
      content={
        <span className="map-node__tip">
          <span>Edit hop</span>
          {hop.via.length > VIA_CH && <span className="map-node__tip-detail">{hop.via}</span>}
          {also && <span className="map-node__tip-detail">Also via: {also}</span>}
        </span>
      }
    >
      <button type="button" onClick={() => ctx.onEditHop(hop)} className="map-node__via">
        <span className="map-node__via-text">via {hop.via}</span>
      </button>
    </Tooltip>
  );
}

/**
 * A host on the map: glyph, name to its page and its access; IP, then the public address it is published on, faint;
 * how it was reached (or that it has no hop yet); and its tunnels or the need for one.
 */
export function HostNode({ host, node, ctx, style, focused, onHover, ref }: {
  host: Host;
  node: PathNode | null;
  ctx: NodeContext;
  style: CSSProperties;
  focused: boolean;
  onHover: (hostId: string | undefined) => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const tunnels = ctx.tunnelsVia(host.id);
  const needsTunnel = host.dualHomed && tunnels.length === 0;
  return (
    <div
      ref={ref}
      data-host-node={host.id}
      data-focused={focused ? "" : undefined}
      className="map-node"
      style={style}
      onMouseEnter={() => onHover(host.id)}
      onMouseLeave={() => onHover(undefined)}
    >
      <div className="map-node__head">
        <HostGlyph column={host.boardColumn} />
        <Link to={`/e/${ctx.engagementId}/h/${host.id}`} title={host.name} className="map-node__name">
          {host.name}
        </Link>
        {host.access !== "none" && <Chip variant="accent">{host.access}</Chip>}
      </div>
      {(host.ip || host.publishedIp) && (
        <span className="map-node__ip">
          {host.ip}
          {host.publishedIp && (
            <Tooltip content={`Published as ${host.publishedIp}`}>
              <span className="map-node__published">
                {host.ip && <span aria-hidden className="map-node__published-dot">·</span>}
                {/* The tooltip only opens on hover: a screen reader hears what the address is from here. */}
                <span className="map-node__sr-only">{host.ip ? " published as " : "Published as "}</span>
                {host.publishedIp}
              </span>
            </Tooltip>
          )}
        </span>
      )}
      <ViaLine host={host} node={node} ctx={ctx} />
      {(tunnels.length > 0 || needsTunnel) && (
        <ChipSet className="map-node__chips">
          {tunnels.map((t) => <TunnelChip key={t.id} tunnel={t} onEdit={() => ctx.onEditTunnel(t)} />)}
          {needsTunnel && (
            <Tooltip content="Add a tunnel through this host">
              <button
                type="button"
                aria-label={`Needs tunnel: add one via ${host.name}`}
                onClick={() => ctx.onNeedsTunnel(host)}
                className="map-node__chip-button"
              >
                <Chip variant="warn" className="map-node__chip">Needs tunnel</Chip>
              </button>
            </Tooltip>
          )}
        </ChipSet>
      )}
    </div>
  );
}

/** The root: Kali, with the attacker IP from Settings under it when it is set; "you" beside it in the Public network. */
export function KaliNode({ attackerIp, you = false, style, ref }: {
  attackerIp: string;
  you?: boolean;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className="map-node map-node--kali" style={style}>
      <div className="map-node__head map-node__head--kali">
        {/* Large: the dragon is unreadable at the 16px muted default. */}
        <BrandIcon brand="kali" large />
        <span className="map-node__kali">Kali</span>
        {you && <span className="map-node__you">you</span>}
      </div>
      {attackerIp && <span className="map-node__ip map-node__ip--kali">{attackerIp}</span>}
    </div>
  );
}
