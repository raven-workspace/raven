import { Stack, X } from "@phosphor-icons/react";
import type { MouseEvent } from "react";
import { Button, IconButton } from "../../../ui";
import "./ArsenalSuggestion.scss";

/** The chip's height with its 4px margin above and below (design spec §2.3: 28 tall, margin 4px 16px). */
const CHIP_ROOM_PX = 36;

/** Where the pane's cells are, in CSS pixels from the screen's top-left corner. */
export interface CellBox {
  width: number;
  height: number;
  cols: number;
  rows: number;
}

export interface ArsenalSuggestionProps {
  /** The wordlist path the Arsenal suggests. */
  path: string;
  /** The cursor's cell in the viewport, where the typed line ends. */
  col: number;
  row: number;
  /** The column the preview stops before: short of a right-hand prompt on the row, else the pane's width. */
  end: number;
  cells: CellBox;
  onInsert: () => void;
  onDismiss: () => void;
}

/**
 * Where the chip's box (its 4px margin included) starts, in CSS pixels from the screen's top: under the prompt's row
 * when it fits there, else over the rows above it when those fit it, else on whichever side has more room. Always
 * inside the pane, so Insert and Dismiss never leave it; a pane shorter than the chip shows it from its top.
 */
export function chipPlace(row: number, cells: CellBox): number {
  const pane = cells.rows * cells.height;
  const below = (row + 1) * cells.height;
  const above = row * cells.height;
  const roomBelow = pane - below;
  const top = roomBelow >= CHIP_ROOM_PX || roomBelow >= above ? below : above - CHIP_ROOM_PX;
  return Math.max(0, Math.min(top, pane - CHIP_ROOM_PX));
}

/** A press on the chip leaves focus in the terminal, so the next key still goes to the shell. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/**
 * The Arsenal suggestion (design spec §2.3, RAV-220): after the typed command, the rest of the line it suggests (a
 * wordlist path) in `--faint`, a preview only, and under the prompt a compact chip: Stack, "Wordlist from Arsenal",
 * Insert, which types the path at the cursor, and Dismiss. Nothing reaches the shell without Insert, and no key takes
 * it, so Tab stays the shell's completion (§3.5, question 11).
 *
 * The preview starts at the cursor, as fish's and zsh-autosuggestions' grey preview does, and is clipped at the pane's
 * right edge, or a cell short of the shell's right-hand prompt, so it never draws over it (RAV-353); with no room left
 * before that prompt, only the chip shows. The chip sits at the rows' left edge, under the prompt; when the prompt is on
 * the pane's last rows, with no room under it, it sits over the row above instead, as VS Code's terminal suggest widget
 * flips above the cursor. It never leaves the pane (`chipPlace`).
 */
export function ArsenalSuggestion({ path, col, row, end, cells, onInsert, onDismiss }: ArsenalSuggestionProps) {
  const chipTop = chipPlace(row, cells);
  const previewCells = Math.max(0, Math.min(end, cells.cols) - col);
  return (
    <div className="arsenal-suggestion">
      {previewCells > 0 && (
        <span
          aria-hidden
          className="arsenal-suggestion__preview"
          data-audit-allow="overflow"
          data-audit-reason="Design spec §2.3: the preview is cut at the pane's right edge, as fish cuts an autosuggestion at the line's end"
          style={{ left: col * cells.width, top: row * cells.height, width: previewCells * cells.width }}
        >
          {path}
        </span>
      )}
      <div
        role="group"
        aria-label="Arsenal suggestion"
        className="arsenal-suggestion__chip"
        style={{ top: chipTop }}
        data-audit-allow="small-target"
        data-audit-reason="Design spec §2.3 and the First-version artboard: Insert 20 tall and Dismiss 20 × 20 in a 28px chip"
      >
        <Stack size={12} aria-hidden className="arsenal-suggestion__icon" />
        <span className="arsenal-suggestion__label">Wordlist from Arsenal</span>
        <Button className="arsenal-suggestion__insert" onMouseDown={keepFocus} onClick={onInsert}>
          Insert
        </Button>
        <IconButton icon={X} iconSize={12} label="Dismiss suggestion" className="arsenal-suggestion__dismiss" onMouseDown={keepFocus} onClick={onDismiss} />
      </div>
    </div>
  );
}
