import { WATCH_CELL_LINE_PX, watchBoardMinWidth, watchCellMinWidth } from "../../layout/windows/watchSizing";
import { type DensitySpec, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import type { ArrayScrollAxes, ArrayShape } from "../array-picker/arrayShape";

const MIN_VISIBLE_ROWS = 3;

export interface WatchBoardMetrics {
  readonly cellMinWidth: number;
  readonly cellMinHeight: number;
  readonly boardInsetX: number;
}

export function watchBoardMetrics(spec: DensitySpec, scrollbarPx: number, withColumnHead: boolean): WatchBoardMetrics {
  const inset = Math.max(0, scrollbarPx);
  return {
    cellMinWidth: watchCellMinWidth(spec, inset),
    cellMinHeight: spec.listRowPx + MIN_VISIBLE_ROWS * (spec.listRowPx + PAIR_ROW_EXTRA_PX) + (withColumnHead ? spec.winColheadPx : 0),
    boardInsetX: inset,
  };
}

const span = (count: number, minPx: number): number => count * (minPx + WATCH_CELL_LINE_PX);

export function watchBoardMinSize(shape: ArrayShape, { cellMinWidth, cellMinHeight }: WatchBoardMetrics): { readonly width: number; readonly height: number } {
  if (shape.cols * shape.rows <= 1) return { width: 0, height: 0 };
  return { width: watchBoardMinWidth(shape.cols, shape.rows, cellMinWidth), height: span(shape.rows, cellMinHeight) };
}

export function watchBoardScrollAxes(body: { readonly width: number; readonly height: number }, shape: ArrayShape, metrics: WatchBoardMetrics): ArrayScrollAxes {
  const min = watchBoardMinSize(shape, metrics);
  return { horizontal: min.width > body.width, vertical: min.height > body.height };
}
