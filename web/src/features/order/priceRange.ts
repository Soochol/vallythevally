export const LADDER_ROW_HEIGHT_PX = 24;
const OVERSCAN_ROWS = 15;

export interface RowRange {
  readonly start: number;
  readonly end: number;
}

export function visibleRowRange(scrollTop: number, viewportHeight: number, rowCount: number, rowHeight = LADDER_ROW_HEIGHT_PX, overscan = OVERSCAN_ROWS): RowRange {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewportHeight)) / rowHeight);
  return { start: Math.min(rowCount, Math.max(0, first - overscan)), end: Math.min(rowCount, Math.max(0, last + overscan)) };
}
