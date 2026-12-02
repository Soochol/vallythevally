import type { Logical } from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { ChartController, ChartViewportSnapshot } from "../../chart/ChartController";
import { kstIsoDate } from "../../lib/kst";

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
  const firstDate = kstIsoDate(bars[0]!.t) as KstDate;
  if (hasOlderBars && firstDate > startDate) return null;
  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < bars.length; i += 1) {
    const d = kstIsoDate(bars[i]!.t) as KstDate;
    if (startIdx === -1 && d >= startDate) startIdx = i;
    if (d <= endDate) endIdx = i;
  }
  if (startIdx < 0 || endIdx < startIdx) return null;
  return { startIdx, endIdx };
}

export function logicalIndexAtX(snapshot: ChartViewportSnapshot, localX: number): number | null {
  if (snapshot.bars.length === 0) return null;
  const plotX = localX - snapshot.plotRect.left;
  const logical = snapshot.timeScale.coordinateToLogical(plotX);
  if (logical === null || !Number.isFinite(logical)) return null;
  return Math.max(0, Math.min(snapshot.bars.length - 1, Math.round(logical)));
}

export function xForLogicalIndex(snapshot: ChartViewportSnapshot, index: number): number | null {
  const coord = snapshot.timeScale.logicalToCoordinate(index as Logical);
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
