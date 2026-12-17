import { type DensitySpec, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import type { ArrayScrollAxes, ArrayShape } from "../array-picker/arrayShape";
import { watchMinColumnWidth } from "./columns";

const MIN_VISIBLE_ROWS = 3;
const CELL_LINE_PX = 1;

export interface WatchBoardMetrics {
  readonly cellMinWidth: number;
  readonly cellMinHeight: number;
}

export function watchBoardMetrics(spec: DensitySpec, scrollbarPx: number, withColumnHead: boolean): WatchBoardMetrics {
  return {
    cellMinWidth: watchMinColumnWidth(spec.rowFontPx, spec.winPadXPx) + scrollbarPx,
    cellMinHeight: spec.listRowPx + MIN_VISIBLE_ROWS * (spec.listRowPx + PAIR_ROW_EXTRA_PX) + (withColumnHead ? spec.winColheadPx : 0),
  };
}

const span = (count: number, minPx: number): number => count * (minPx + CELL_LINE_PX);

export function watchBoardMinSize(shape: ArrayShape, { cellMinWidth, cellMinHeight }: WatchBoardMetrics): { readonly width: number; readonly height: number } {
  if (shape.cols * shape.rows === 1) return { width: 0, height: 0 };
  return { width: span(shape.cols, cellMinWidth), height: span(shape.rows, cellMinHeight) };
}

export function watchBoardScrollAxes(body: { readonly width: number; readonly height: number }, shape: ArrayShape, metrics: WatchBoardMetrics): ArrayScrollAxes {
  const min = watchBoardMinSize(shape, metrics);
  return { horizontal: min.width > body.width, vertical: min.height > body.height };
}
