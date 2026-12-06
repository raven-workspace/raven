import { Fragment, type DragEvent, type KeyboardEvent } from "react";
import { ListMagnifyingGlass } from "@phosphor-icons/react";
import { Link } from "react-router";
import type { Host } from "../../../types/host";
import { cx } from "../../../lib/cx";
import { BrandIcon, Chip } from "../../../ui/index";
import { OS_LABELS } from "../../hosts/columns";
import { ThreadDot } from "../../notes/ThreadDot/ThreadDot";
import { useThreadCounts } from "../../notes/useThreadCounts";
import "./BoardCard.scss";

export interface BoardCardProps {
  host: Host;
  /** Move one column (-1 left, +1 right). */
  onShift: (host: Host, delta: -1 | 1) => void;
  /** This host holds the exam's one Metasploit lock. */
  msf?: boolean;
  /** Findings linked to this host. */
  findings?: number;
}

const findingsLabel = (n: number) => `${n} ${n === 1 ? "finding" : "findings"}`;

/**
 * A host on the board (design §2.6): three rows, the same shape on every card so a lane scans as a list. The head is
 * the name (one line, ellipsis), its marks and the access chip at the right edge; then the IP; then a foot under a
 * hairline with the OS and the findings count.
 */
export function BoardCard({ host, onShift, msf = false, findings = 0 }: BoardCardProps) {
  const threads = useThreadCounts(host.engagementId).byHost.get(host.id) ?? 0;
  const access = host.access !== "none";
  function onDragStart(e: DragEvent) {
    e.dataTransfer.setData("text/plain", host.id);
    e.dataTransfer.effectAllowed = "move";
  }
  // Handled on the card itself, so it only fires while the card has focus.
  function onKeyDown(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    if (e.key === "[" || e.key === "]") {
      e.preventDefault();
      onShift(host, e.key === "[" ? -1 : 1);
    }
  }
  return (
    <Link
      to={`/e/${host.engagementId}/h/${host.id}`}
      draggable
      data-host-id={host.id}
      onDragStart={onDragStart}
      onKeyDown={onKeyDown}
      className="board-card"
    >
      <span className={cx("board-card__head", access && "board-card__head--access")}>
        {/* The name gives way to its marks and the chip; the full name is one hover away. */}
        <span className="board-card__title">
          <span title={host.name} className="board-card__name">{host.name}</span>
          {msf && (
            // The exam's one Metasploit host, so it's never used on a second box by mistake.
            <span role="img" aria-label="Metasploit host" title="Metasploit host" className="board-card__msf">
              <BrandIcon brand="metasploit" />
            </span>
          )}
          <ThreadDot count={threads} />
        </span>
        {access && <Chip variant="accent" size="sm">{host.access}</Chip>}
      </span>
      {/* One line wherever the window can be; in a lane narrower than the address it breaks only after a dot, never
          mid-octet. A host with no IP keeps the row, empty, so every card has the same shape. */}
      <span className="board-card__ip">
        {host.ip?.split(".").map((part, i, all) => (
          <Fragment key={i}>{part}{i < all.length - 1 && <>.<wbr /></>}</Fragment>
        ))}
      </span>
      <span className="board-card__foot">
        {host.os ? (
          // OS is metadata, not state: the brand icon and its name as text (DESIGN.md Chips).
          <span className={cx("board-card__os", host.os === "other" && "board-card__os--plain")}>
            {host.os !== "other" && <BrandIcon brand={host.os} />}
            <span className="board-card__os-name">{OS_LABELS[host.os]}</span>
          </span>
        ) : (
          <span className="board-card__os board-card__os--plain board-card__os--unknown">
            <span className="board-card__os-name">OS unknown</span>
          </span>
        )}
        {findings > 0 && (
          <span title={findingsLabel(findings)} className="board-card__findings">
            <ListMagnifyingGlass size={14} aria-hidden="true" className="board-card__findings-icon" />
            <span aria-hidden="true">{findings}</span>
            <span className="board-card__vh">{findingsLabel(findings)}</span>
          </span>
        )}
      </span>
    </Link>
  );
}
