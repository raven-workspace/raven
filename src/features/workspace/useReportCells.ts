import { useEffect, useLayoutEffect, useRef } from "react";
import { create } from "zustand";

/** What the report puts in the status bar while the Report tab is in front (design §1.5, §5.7). */
export interface ReportCells {
  fileName: string;
  osidValid: boolean;
  /** When the report is due; null hides Due in (labs). */
  dueAt: number | null;
  ready: number;
  targets: number;
  /** Failing checks across the report. */
  todo: number;
}

export interface PublishedReportCells {
  engagementId: string;
  cells: ReportCells;
  /** Moves focus to the open tab's To do list, at the top of the evidence column. Never opens a panel. */
  onTodo(): void;
}

/** The report's cells, while a report is mounted: null otherwise, and the bar shows the engagement's cells. */
export const useReportCellsStore = create<{ published: PublishedReportCells | null }>(() => ({ published: null }));

/** The report's cells for this engagement while its Report tab is in front, or null: the one lookup every reader uses. */
export function useReportCells(engagementId: string): PublishedReportCells | null {
  return useReportCellsStore((s) => (s.published?.engagementId === engagementId ? s.published : null));
}

/**
 * Puts the report's cells in the status bar for as long as the caller is mounted (the Report tab is in front, since
 * only the tab in front is rendered); unmounting brings the engagement cells back. `onTodo` may change every render.
 */
export function usePublishReportCells(engagementId: string, cells: ReportCells, onTodo: () => void) {
  const todoRef = useRef(onTodo);
  useLayoutEffect(() => {
    todoRef.current = onTodo;
  });
  const { fileName, osidValid, dueAt, ready, targets, todo } = cells;
  useEffect(() => {
    useReportCellsStore.setState({
      published: { engagementId, cells: { fileName, osidValid, dueAt, ready, targets, todo }, onTodo: () => todoRef.current() },
    });
  }, [engagementId, fileName, osidValid, dueAt, ready, targets, todo]);
  useEffect(
    () => () => {
      if (useReportCellsStore.getState().published?.engagementId === engagementId) useReportCellsStore.setState({ published: null });
    },
    [engagementId],
  );
}
