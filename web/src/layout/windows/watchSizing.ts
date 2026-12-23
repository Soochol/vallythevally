import type { DensitySpec } from "../../persist/density";
import { LIST_COLUMN_GAP, LIST_EDGE, LIST_NAME_MIN, LIST_PRICE_WIDTH, WATCH_MARK_WIDTH } from "../listMetrics";
import type { WatchGrid } from "./watchGrid";

export const WATCH_CELL_LINE_PX = 1;
export const WATCH_BASE_ROW_FONT_PX = 13;

export const scaleWatchWidth = (px: number, rowFontPx: number): number =>
  Math.ceil((px * Math.max(rowFontPx, WATCH_BASE_ROW_FONT_PX)) / WATCH_BASE_ROW_FONT_PX);

export const watchMinColumnWidth = (rowFontPx: number, edgePx: number = LIST_EDGE): number =>
  edgePx * 2
  + WATCH_MARK_WIDTH
  + LIST_COLUMN_GAP + scaleWatchWidth(LIST_NAME_MIN, rowFontPx)
  + LIST_COLUMN_GAP + scaleWatchWidth(LIST_PRICE_WIDTH, rowFontPx);

export const watchCellMinWidth = (spec: Pick<DensitySpec, "rowFontPx" | "winPadXPx">, scrollbarPx: number): number =>
  watchMinColumnWidth(spec.rowFontPx, spec.winPadXPx) + Math.max(0, scrollbarPx);

export const watchBoardMinWidth = (cols: number, rows: number, cellMinWidth: number): number =>
  cols * rows <= 1 ? 0 : cols * (cellMinWidth + WATCH_CELL_LINE_PX);

export function watchWindowMinWidth(
  grid: Pick<WatchGrid, "cols" | "rows"> | undefined,
  spec: Pick<DensitySpec, "rowFontPx" | "winPadXPx">,
  scrollbarPx: number,
): number | undefined {
  if (!grid || grid.cols * grid.rows <= 1) return undefined;
  const scrollbar = Math.max(0, scrollbarPx);
  return watchBoardMinWidth(grid.cols, grid.rows, watchCellMinWidth(spec, scrollbar)) + scrollbar;
}
