import type { ArrayScrollAxes, ArrayShape } from "../array-picker/arrayShape";

export const TAPE_DEPTH = 10;
export const MIN_ROW_HEIGHT = 14;
export const MAX_ROW_HEIGHT = 22;
export const MIN_CELL_WIDTH = 148;

export interface TapeGridMetrics {
  readonly gridPadX: number;
  readonly gridPadY: number;
  readonly gridGap: number;
  readonly cardHeadHeight: number;
  readonly cardFootHeight: number;
}

export interface TapeBodySize {
  readonly width: number;
  readonly height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function chrome(showTotals: boolean, metrics: TapeGridMetrics): number {
  return metrics.cardHeadHeight + (showTotals ? metrics.cardFootHeight : 0);
}

export function tapeRowHeight(body: TapeBodySize, shape: ArrayShape, showTotals: boolean, metrics: TapeGridMetrics): number {
  const available = (body.height - 2 * metrics.gridPadY - metrics.gridGap * (shape.rows - 1)) / shape.rows;
  const raw = Math.floor((available - chrome(showTotals, metrics)) / (2 * TAPE_DEPTH));
  return clamp(raw, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
}

export function tapeCellMinHeight(rowHeight: number, showTotals: boolean, metrics: TapeGridMetrics): number {
  return chrome(showTotals, metrics) + 2 * TAPE_DEPTH * rowHeight;
}

export function tapeGridMinSize(shape: ArrayShape, showTotals: boolean, metrics: TapeGridMetrics): TapeBodySize {
  return {
    width: shape.cols * MIN_CELL_WIDTH + metrics.gridGap * (shape.cols - 1) + 2 * metrics.gridPadX,
    height: shape.rows * tapeCellMinHeight(MIN_ROW_HEIGHT, showTotals, metrics) + metrics.gridGap * (shape.rows - 1) + 2 * metrics.gridPadY,
  };
}

export function tapeScrollAxes(body: TapeBodySize, shape: ArrayShape, showTotals: boolean, metrics: TapeGridMetrics): ArrayScrollAxes {
  const min = tapeGridMinSize(shape, showTotals, metrics);
  return { horizontal: min.width > body.width, vertical: min.height > body.height };
}
