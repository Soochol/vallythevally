import type { LadderRow } from "../market-window/ladder";

export const MIN_DOCK_ROWS = 3;
export const DETAIL_DOCK_ROWS = 5;
export const MIN_DOCK_HEIGHT_PX = 60;
export const DETAIL_DOCK_HEIGHT_PX = 110;
export const MIN_DOCK_WIDTH_PX = 160;
export const LADDER_TOP_PAD_PX = 4;

export interface DockHorizontalSpan {
  readonly leftPx: number;
  readonly widthPx: number;
}

export interface DockPlacement {
  readonly position: "top" | "bottom";
  readonly startRow: number;
  readonly rowCount: number;
  readonly topPx: number;
  readonly leftPx: number;
  readonly heightPx: number;
  readonly widthPx: number;
  readonly showDetails: boolean;
}

export interface EmptyRowDockInput {
  readonly rows: readonly LadderRow[];
  readonly rowHeightPx: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly headHeightPx: number;
  readonly containerWidth: number;
  readonly topPadPx?: number;
  readonly pinnedTopPx?: number;
  readonly pinnedBottomPx?: number;
  readonly topSpan?: DockHorizontalSpan;
  readonly bottomSpan?: DockHorizontalSpan;
}

function bandPlacement(
  position: "top" | "bottom",
  blockStart: number,
  blockEnd: number,
  rowHeightPx: number,
  visibleTopPx: number,
  visibleBottomPx: number,
  span: DockHorizontalSpan,
  topPadPx: number,
): DockPlacement | null {
  if (blockEnd - blockStart < MIN_DOCK_ROWS) return null;
  const leftPx = Math.max(0, Math.round(span.leftPx));
  const widthPx = Math.max(0, Math.floor(span.widthPx));
  if (widthPx < MIN_DOCK_WIDTH_PX) return null;
  const bandTopPx = topPadPx + blockStart * rowHeightPx;
  const bandBottomPx = topPadPx + blockEnd * rowHeightPx;
  const clippedTop = Math.max(bandTopPx, visibleTopPx);
  const clippedBottom = Math.min(bandBottomPx, visibleBottomPx);
  const heightPx = Math.floor(clippedBottom - clippedTop);
  const visibleRows = Math.floor(heightPx / rowHeightPx);
  if (visibleRows < MIN_DOCK_ROWS || heightPx < MIN_DOCK_HEIGHT_PX) return null;
  const startRow = Math.max(blockStart, Math.floor((clippedTop - topPadPx) / rowHeightPx));
  return {
    position,
    startRow,
    rowCount: visibleRows,
    topPx: Math.round(clippedTop),
    leftPx,
    heightPx,
    widthPx,
    showDetails: visibleRows >= DETAIL_DOCK_ROWS && heightPx >= DETAIL_DOCK_HEIGHT_PX,
  };
}

export function computeEmptyRowDock({
  rows,
  rowHeightPx,
  scrollTop,
  viewportHeight,
  headHeightPx,
  containerWidth,
  topPadPx = LADDER_TOP_PAD_PX,
  pinnedTopPx = 0,
  pinnedBottomPx = 0,
  topSpan,
  bottomSpan,
}: EmptyRowDockInput): DockPlacement | null {
  if (rows.length === 0 || !(rowHeightPx > 0) || !(viewportHeight > headHeightPx)) return null;
  const firstPriced = rows.findIndex((row) => row.price !== null);
  if (firstPriced < 0) return null;

  let lastPriced = rows.length - 1;
  while (lastPriced >= 0 && rows[lastPriced]!.price === null) lastPriced--;

  const scrolledTopPx = Math.max(0, scrollTop);
  const visibleTopPx = scrolledTopPx > 0 ? scrolledTopPx + pinnedTopPx : 0;
  const visibleBottomPx = scrolledTopPx + Math.max(0, viewportHeight - headHeightPx) - pinnedBottomPx;
  const fullSpan: DockHorizontalSpan = { leftPx: 0, widthPx: containerWidth };

  const topDock = bandPlacement(
    "top",
    0,
    firstPriced,
    rowHeightPx,
    visibleTopPx,
    visibleBottomPx,
    topSpan ?? fullSpan,
    topPadPx,
  );
  if (topDock !== null) return topDock;

  return bandPlacement(
    "bottom",
    lastPriced + 1,
    rows.length,
    rowHeightPx,
    visibleTopPx,
    visibleBottomPx,
    bottomSpan ?? fullSpan,
    topPadPx,
  );
}

export function sameDockPlacement(a: DockPlacement | null, b: DockPlacement | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.position === b.position
    && a.startRow === b.startRow
    && a.rowCount === b.rowCount
    && a.topPx === b.topPx
    && a.leftPx === b.leftPx
    && a.heightPx === b.heightPx
    && a.widthPx === b.widthPx
    && a.showDetails === b.showDetails
  );
}
