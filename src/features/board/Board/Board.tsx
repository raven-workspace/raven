import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useParams } from "react-router";
import { BOARD_COLUMNS, type BoardColumn, type Host } from "../../../types/host";
import { Button, EmptyState, labelClass, queryState } from "../../../ui/index";
import { cx } from "../../../lib/cx";
import { COLUMN_LABELS } from "../../hosts/columns";
import { HostDialog } from "../../hosts/HostDialog/HostDialog";
import { useHostMutations, useHosts } from "../../hosts/queries";
import { BoardCard } from "../BoardCard/BoardCard";
import "./Board.scss";
import { useEngagement } from "../../engagements/queries";
import { useFindings } from "../../findings/queries";

export function Board() {
  const { id = "" } = useParams();
  const hosts = useHosts(id);
  const msfHostId = useEngagement(id).data?.msfHostId ?? null;
  const findings = useFindings(id).data;
  const { move } = useHostMutations(id);
  const [over, setOver] = useState<BoardColumn | null>(null);
  const [adding, setAdding] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const refocus = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // Findings per host, for the count in each card's foot.
  const findingCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of findings ?? []) for (const h of f.hostIds) counts.set(h, (counts.get(h) ?? 0) + 1);
    return counts;
  }, [findings]);

  // A moved card remounts in its new column; give it focus back, and scroll its lane into view when the lanes are
  // wider than the editor (design §2.6).
  useEffect(() => {
    const hostId = refocus.current;
    if (!hostId) return;
    const el = root.current?.querySelector<HTMLElement>(
      `[data-host-id="${hostId}"]`,
    );
    if (el) {
      el.focus({ preventScroll: true });
      el.closest("section")?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
      el.scrollIntoView?.({ inline: "nearest", block: "nearest" });
      refocus.current = null;
    }
  }, [hosts.data]);

  const state = queryState([hosts], "hosts");
  if (state) return state;
  const list = hosts.data ?? [];
  if (hosts.isSuccess && list.length === 0) {
    return (
      <>
        <EmptyState
          title="No hosts yet"
          body="Hosts are added from single IPs in the scope, from log entries, or by hand."
          action={<Button onClick={() => setAdding(true)}>Add host</Button>}
        />
        <HostDialog open={adding} onOpenChange={setAdding} engagementId={id} />
      </>
    );
  }

  function moveHost(host: Host, column: BoardColumn) {
    move.mutate(
      { id: host.id, column },
      {
        onSuccess: () => setMoveError(null),
        onError: (e) => {
          // The card stays put, so a later refetch must not pull focus back to it.
          if (refocus.current === host.id) refocus.current = null;
          setMoveError(`Couldn't move ${host.name}: ${e.message}`);
        },
      },
    );
  }

  function shift(host: Host, delta: -1 | 1) {
    const next = BOARD_COLUMNS[BOARD_COLUMNS.indexOf(host.boardColumn) + delta];
    if (!next) return;
    refocus.current = host.id;
    moveHost(host, next);
  }

  function onDrop(e: DragEvent, column: BoardColumn) {
    e.preventDefault();
    setOver(null);
    const hostId = e.dataTransfer.getData("text/plain");
    const host = list.find((h) => h.id === hostId);
    if (host && host.boardColumn !== column) moveHost(host, column);
  }

  return (
    <div
      className="board"
      style={{ gridTemplateRows: moveError ? "auto 1fr" : "1fr" }}
    >
      {moveError && (
        <p role="alert" className="board__error">
          {moveError}
        </p>
      )}
      {/* Lanes share two rows (DESIGN.md Layout rule 5), so every lane's first card starts on the same line. A lane never
          squeezes below 232px, which fits "Vulnerability detection" and its count on one line: narrower than six of
          those, the editor scrolls sideways (design §2.6). */}
      <div
        ref={root}
        className="board__lanes"
        style={{
          gridTemplateColumns: `repeat(${BOARD_COLUMNS.length}, minmax(232px, 1fr))`,
          gridTemplateRows: "auto 1fr",
        }}
      >
        {BOARD_COLUMNS.map((col) => {
          const cards = list.filter((h) => h.boardColumn === col);
          return (
            <section
              key={col}
              aria-label={COLUMN_LABELS[col]}
              data-over={over === col ? "true" : undefined}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setOver(col);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                  setOver(null);
              }}
              onDrop={(e) => onDrop(e, col)}
              style={{ gridRow: "span 2", gridTemplateRows: "subgrid" }}
              // A filled surface, not an outline; the drop target (data-over) gets the edge.
              className="board__lane"
            >
              <header className="board__lane-header">
                <div className="board__lane-heading">
                  <span lang="en" className={cx(labelClass, "board__lane-title")}>{COLUMN_LABELS[col]}</span>
                  <span className={cx("board__count", !cards.length && "board__count--empty")}>{cards.length}</span>
                </div>
              </header>
              <div data-lane-body className="board__lane-body">
                {cards.map((h) => (
                  <BoardCard key={h.id} host={h} onShift={shift} msf={h.id === msfHostId} findings={findingCounts.get(h.id)} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
