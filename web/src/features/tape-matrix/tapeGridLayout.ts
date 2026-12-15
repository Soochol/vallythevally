export const TAPE_DEPTH = 10;
export const MIN_ROW_HEIGHT = 14;
export const MAX_ROW_HEIGHT = 22;
export const MIN_CELL_WIDTH = 148;
const CELL_BORDER_Y = 2;

export interface TapeGridMetrics {
  readonly gridPad: number;
  readonly gridGap: number;
  readonly cardHeadHeight: number;
  readonly cardFootHeight: number;
}

export interface TapeBodySize {
  readonly width: number;
  readonly height: number;
}

export interface TapeGridShape {
  readonly cols: number;
  readonly rows: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function chrome(showTotals: boolean, metrics: TapeGridMetrics): number {
  return metrics.cardHeadHeight + (showTotals ? metrics.cardFootHeight : 0) + CELL_BORDER_Y;
}

export function tapeRowHeight(body: TapeBodySize, shape: TapeGridShape, showTotals: boolean, metrics: TapeGridMetrics): number {
  const available = (body.height - 2 * metrics.gridPad - metrics.gridGap * (shape.rows - 1)) / shape.rows;
  const raw = Math.floor((available - chrome(showTotals, metrics)) / (2 * TAPE_DEPTH));
  return clamp(raw, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
}

export function tapeCellMinHeight(rowHeight: number, showTotals: boolean, metrics: TapeGridMetrics): number {
  return chrome(showTotals, metrics) + 2 * TAPE_DEPTH * rowHeight;
}

export interface TapeScrollAxes {
  readonly horizontal: boolean;
  readonly vertical: boolean;
}

export function tapeScrollAxes(body: TapeBodySize, shape: TapeGridShape, showTotals: boolean, metrics: TapeGridMetrics): TapeScrollAxes {
  const width = shape.cols * MIN_CELL_WIDTH + metrics.gridGap * (shape.cols - 1) + 2 * metrics.gridPad;
  const height = shape.rows * tapeCellMinHeight(MIN_ROW_HEIGHT, showTotals, metrics) + metrics.gridGap * (shape.rows - 1) + 2 * metrics.gridPad;
  return { horizontal: width > body.width, vertical: height > body.height };
}

export function tapeLayoutNote(hiddenSymbols: number, axes: TapeScrollAxes): string {
  if (hiddenSymbols > 0) return `${hiddenSymbols}종목이 가려집니다. 다시 늘리면 돌아옵니다.`;
  if (axes.horizontal && axes.vertical) return "지금 창 크기에서는 가로와 세로로 스크롤합니다.";
  if (axes.horizontal) return "지금 창 크기에서는 가로로 스크롤합니다.";
  if (axes.vertical) return "지금 창 크기에서는 세로로 스크롤합니다.";
  return "지금 창에 다 들어갑니다.";
}
