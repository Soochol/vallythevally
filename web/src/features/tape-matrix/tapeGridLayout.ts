import { type GridCols, MAX_TAPE_MATRIX_SYMBOLS, type TapeDepth } from "../../layout/windows/tapeMatrixConfig";

export const GRID_PAD = 6;
export const GRID_GAP = 6;
export const MIN_CARD_WIDTH = 164;
export const AUTO_MIN_CARD_WIDTH = 208;
export const CARD_HEAD_HEIGHT = 28;
export const CARD_FOOT_HEIGHT = 22;
export const CARD_BORDER_Y = 2;
export const ROW_HEIGHT_REGULAR = 18;
export const ROW_HEIGHT_COMPACT = 16;
export const MIN_FIT_DEPTH = 5;
export const MAX_FIT_DEPTH = 10;

export interface TapeGridMetrics {
  readonly gridPad: number;
  readonly gridGap: number;
  readonly cardHeadHeight: number;
  readonly cardFootHeight: number;
  readonly rowRegular: number;
  readonly rowCompact: number;
}

export interface TapeGridLayoutInput {
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly count: number;
  readonly cols: GridCols;
  readonly depth: TapeDepth;
  readonly showTotals: boolean;
  readonly allowGhost?: boolean;
  readonly metrics?: Partial<TapeGridMetrics>;
}

export interface TapeGridLayout {
  readonly cols: number;
  readonly fitCols: number;
  readonly rows: number;
  readonly depth: number;
  readonly rowHeight: number;
  readonly cardWidth: number;
  readonly cardHeight: number;
  readonly ghost: boolean;
  readonly scroll: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function maxFitColumns(bodyWidth: number): number {
  const inner = Math.max(0, bodyWidth - 2 * GRID_PAD);
  return clamp(Math.floor((inner + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP)), 1, 4);
}

export function autoColumns(bodyWidth: number): number {
  const inner = Math.max(0, bodyWidth - 2 * GRID_PAD);
  return clamp(Math.floor((inner + GRID_GAP) / (AUTO_MIN_CARD_WIDTH + GRID_GAP)), 1, 4);
}

export function tapeGridLayout(input: TapeGridLayoutInput): TapeGridLayout {
  const { bodyWidth, bodyHeight, count, cols: settingCols, depth: settingDepth, showTotals, allowGhost = false, metrics } = input;
  const gridPad = metrics?.gridPad ?? GRID_PAD;
  const gridGap = metrics?.gridGap ?? GRID_GAP;
  const cardHeadHeight = metrics?.cardHeadHeight ?? CARD_HEAD_HEIGHT;
  const cardFootHeight = metrics?.cardFootHeight ?? CARD_FOOT_HEIGHT;
  const rowRegular = metrics?.rowRegular ?? ROW_HEIGHT_REGULAR;
  const rowCompact = metrics?.rowCompact ?? ROW_HEIGHT_COMPACT;
  const inner = Math.max(0, bodyWidth - 2 * gridPad);
  const fitCols = clamp(Math.floor((inner + gridGap) / (MIN_CARD_WIDTH + gridGap)), 1, 4);
  const auto = clamp(Math.floor((inner + gridGap) / (AUTO_MIN_CARD_WIDTH + gridGap)), 1, 4);
  let cols = settingCols === "auto" ? auto : Math.min(Number(settingCols), fitCols);
  const ghost = allowGhost && count > 0 && count < MAX_TAPE_MATRIX_SYMBOLS && (count % cols !== 0 || count < cols);
  const cells = count + (ghost ? 1 : 0);
  if (settingCols === "auto") {
    cols = Math.max(1, Math.min(cols, Math.max(cells, 1)));
  }
  const rows = Math.max(1, Math.ceil(cells / cols));
  const avail = (bodyHeight - 2 * gridPad - gridGap * (rows - 1)) / rows;
  const chrome = cardHeadHeight + (showTotals ? cardFootHeight : 0) + CARD_BORDER_Y;

  let depth: number;
  let rowHeight = rowRegular;
  if (settingDepth === "fit") {
    const depthRegular = Math.floor((avail - chrome) / (rowRegular * 2));
    const depthCompact = Math.floor((avail - chrome) / (rowCompact * 2));
    if (depthRegular >= MAX_FIT_DEPTH) {
      depth = MAX_FIT_DEPTH;
    } else if (depthCompact > depthRegular && depthCompact >= MIN_FIT_DEPTH) {
      depth = Math.min(MAX_FIT_DEPTH, depthCompact);
      rowHeight = rowCompact;
    } else {
      depth = depthRegular;
    }
    depth = clamp(depth, MIN_FIT_DEPTH, MAX_FIT_DEPTH);
  } else {
    depth = Number(settingDepth);
  }

  const cardWidth = (inner - gridGap * (cols - 1)) / cols;
  const cardHeight = chrome + depth * 2 * rowHeight;
  const totalHeight = rows * cardHeight + (rows - 1) * gridGap + 2 * gridPad;
  const scroll = totalHeight > bodyHeight + 1;

  return {
    cols,
    fitCols,
    rows,
    depth,
    rowHeight,
    cardWidth,
    cardHeight,
    ghost,
    scroll,
  };
}
