import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { Period } from "../../api/generated/Period";
import type { ChartController, ChartViewportSnapshot } from "../../chart/ChartController";
import { barInterval } from "../../chart/crosshairSync";
import { DAY_SECONDS, kstDayStartOfIsoDate } from "../../lib/kst";
import { isIntraday } from "../../lib/time";

const BARS_PER_TRADING_DAY: Readonly<Record<Period, number>> = {
  "1m": 390,
  "3m": 130,
  "5m": 78,
  "10m": 39,
  "15m": 26,
  "30m": 13,
  "60m": 7,
  "120m": 4,
  "240m": 2,
  D: 1,
  W: 1 / 5,
  M: 1 / 21,
  Q: 1 / 63,
  Y: 1 / 250,
};
const INTRADAY_MAX_PAD_DAYS = 1;

export function barsForTradingDays(days: number, period: Period): number {
  return Math.max(1, Math.round(days * BARS_PER_TRADING_DAY[period]));
}

export interface DateIndexRange {
  readonly startIdx: number;
  readonly endIdx: number;
}

export function findDateIndices(
  bars: readonly Bar[],
  startDate: KstDate,
  endDate: KstDate,
  hasOlderBars: boolean,
  period: Period,
): DateIndexRange | null {
  if (bars.length === 0 || startDate > endDate) return null;
  const startDayStart = kstDayStartOfIsoDate(startDate);
  const endDayEnd = kstDayStartOfIsoDate(endDate) + DAY_SECONDS;
  if (hasOlderBars && bars[0]!.t >= startDayStart + DAY_SECONDS) return null;
  const startIdx = firstIndexWhere(bars, (bar) => barInterval(bar.t, period).end > startDayStart);
  const endIdx = firstIndexWhere(bars, (bar) => bar.t >= endDayEnd) - 1;
  if (startIdx >= bars.length || endIdx < startIdx) return null;
  return { startIdx, endIdx };
}

function firstIndexWhere(bars: readonly Bar[], reached: (bar: Bar) => boolean): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (reached(bars[mid]!)) high = mid;
    else low = mid + 1;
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

export type FocusCoverage = "whole" | "loaded";

export function focusControllerDateRange(
  controller: ChartController,
  startDate: KstDate,
  endDate: KstDate,
  rightPadDays: number,
  coverage: FocusCoverage = "whole",
): boolean {
  const snapshot = controller.viewportSnapshot();
  if (!snapshot || snapshot.period === null) return false;
  const period = snapshot.period;
  const hasOlderBars = coverage === "whole" && snapshot.hasOlderBars;
  const indices = findDateIndices(snapshot.bars, startDate, endDate, hasOlderBars, period);
  if (!indices) return false;
  const padDays = isIntraday(period) ? Math.min(rightPadDays, INTRADAY_MAX_PAD_DAYS) : rightPadDays;
  const rightPadBars = barsForTradingDays(padDays, period);
  const span = Math.max(55, (indices.endIdx - indices.startIdx + 1) + rightPadBars + 32);
  const to = indices.endIdx + rightPadBars + 2;
  const from = to - span;
  controller.focusVisibleRange(from, to);
  return true;
}
