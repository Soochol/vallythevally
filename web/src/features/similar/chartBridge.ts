import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { ChartController, ChartViewportSnapshot } from "../../chart/ChartController";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { DAY_SECONDS, KST_OFFSET_SECONDS } from "../../lib/kst";

export interface DateIndexRange {
  readonly startIdx: number;
  readonly endIdx: number;
}

export function findDateIndices(
  bars: readonly Bar[],
  startDate: KstDate,
  endDate: KstDate,
  hasOlderBars: boolean,
): DateIndexRange | null {
  if (bars.length === 0 || startDate > endDate) return null;
  const startDayStart = kstDayStartOfIsoDate(startDate);
  const endDayEnd = kstDayStartOfIsoDate(endDate) + DAY_SECONDS;
  if (hasOlderBars && bars[0]!.t >= startDayStart + DAY_SECONDS) return null;
  const startIdx = firstIndexAtOrAfter(bars, startDayStart);
  const endIdx = firstIndexAtOrAfter(bars, endDayEnd) - 1;
  if (startIdx >= bars.length || endIdx < startIdx) return null;
  return { startIdx, endIdx };
}

function kstDayStartOfIsoDate(date: KstDate): UnixSeconds {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000) - KST_OFFSET_SECONDS;
}

function firstIndexAtOrAfter(bars: readonly Bar[], t: UnixSeconds): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (bars[mid]!.t < t) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function logicalIndexAtX(snapshot: ChartViewportSnapshot, localX: number): number | null {
  if (snapshot.bars.length === 0) return null;
  const plotX = localX - snapshot.plotRect.left;
  const logical = snapshot.xToLogical(plotX);
  if (logical === null || !Number.isFinite(logical)) return null;
  return Math.max(0, Math.min(snapshot.bars.length - 1, Math.round(logical)));
}

export function xForLogicalIndex(snapshot: ChartViewportSnapshot, index: number): number | null {
  const coord = snapshot.logicalToX(index);
  return coord !== null && Number.isFinite(coord) ? coord + snapshot.plotRect.left : null;
}

export function isPointInsidePlot(snapshot: ChartViewportSnapshot, localX: number, localY: number): boolean {
  const plot = snapshot.plotRect;
  return (
    plot.width > 0 &&
    plot.height > 0 &&
    localX >= plot.left &&
    localX <= plot.left + plot.width &&
    localY >= plot.top &&
    localY <= plot.top + plot.height
  );
}

export function focusControllerDateRange(
  controller: ChartController,
  startDate: KstDate,
  endDate: KstDate,
  rightPadBars: number,
): boolean {
  const snapshot = controller.viewportSnapshot();
  if (!snapshot) return false;
  const indices = findDateIndices(snapshot.bars, startDate, endDate, snapshot.hasOlderBars);
  if (!indices) return false;
  const span = Math.max(55, (indices.endIdx - indices.startIdx + 1) + rightPadBars + 32);
  const to = indices.endIdx + rightPadBars + 2;
  const from = to - span;
  controller.focusVisibleRange(from, to);
  return true;
}
