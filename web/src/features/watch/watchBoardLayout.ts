import { type DensitySpec, PAIR_ROW_EXTRA_PX } from "../../persist/density";
import type { ArrayScrollAxes, ArrayShape } from "../array-picker/arrayShape";
import { watchMinColumnWidth } from "./columns";

const MIN_VISIBLE_ROWS = 3;

export interface WatchBoardMetrics {
  readonly cellMinWidth: number;
  readonly cellMinHeight: number;
  readonly gap: number;
}

export function watchBoardMetrics(spec: DensitySpec, scrollbarPx: number, withColumnHead: boolean): WatchBoardMetrics {
  return {
    cellMinWidth: watchMinColumnWidth(spec.rowFontPx, spec.winPadXPx) + scrollbarPx,
    cellMinHeight: spec.listRowPx + MIN_VISIBLE_ROWS * (spec.listRowPx + PAIR_ROW_EXTRA_PX) + (withColumnHead ? spec.winColheadPx : 0),
    gap: spec.winGapPx + 2,
  };
}

const span = (count: number, minPx: number, gap: number): number => count * minPx + (count + 1) * gap;

export function watchBoardMinSize(shape: ArrayShape, { cellMinWidth, cellMinHeight, gap }: WatchBoardMetrics): { readonly width: number; readonly height: number } {
  if (shape.cols * shape.rows === 1) return { width: 0, height: 0 };
  return { width: span(shape.cols, cellMinWidth, gap), height: span(shape.rows, cellMinHeight, gap) };
}

export function watchBoardScrollAxes(body: { readonly width: number; readonly height: number }, shape: ArrayShape, metrics: WatchBoardMetrics): ArrayScrollAxes {
  const min = watchBoardMinSize(shape, metrics);
  return { horizontal: min.width > body.width, vertical: min.height > body.height };
}
