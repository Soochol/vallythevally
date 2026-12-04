import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { Quote } from "../../api/generated/Quote";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { DAY_SECONDS, KST_OFFSET_SECONDS, kstDay } from "../../lib/kst";

export const OBSERVATION_DAY_CUTOFF_SECONDS = (7 * 60 + 45) * 60;

export interface IntradayPoint {
  readonly minute: number;
  readonly close: number;
  readonly change: number;
  readonly pct: number;
}

export interface SeriesIntradayData {
  readonly day: number;
  readonly dayLabel: string;
  readonly base: number;
  readonly points: readonly IntradayPoint[];
  readonly lastPrice: number;
  readonly lastChange: number;
  readonly lastPct: number;
  readonly latestMinute: number;
}

export function kstMinuteOfDay(t: UnixSeconds): number {
  const shifted = t + KST_OFFSET_SECONDS;
  const mod = ((shifted % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  return Math.floor(mod / 60);
}

export function observationDay(nowMs: number): number {
  return kstDay(Math.floor(nowMs / 1000) - OBSERVATION_DAY_CUTOFF_SECONDS);
}

export function formatMonthDay(day: number): string {
  return new Date(day * DAY_SECONDS * 1000).toISOString().slice(5, 10);
}

export function formatMinuteClock(minute: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function pickBaseClose(
  dailyBars: readonly Bar[],
  day: number,
  quote?: Quote | null,
): number | null {
  if (quote && quote.price > 0 && kstDay(quote.t) === day) {
    const implied = quote.price - quote.change;
    if (Number.isFinite(implied) && implied > 0) return implied;
  }
  let priorDay = Number.NEGATIVE_INFINITY;
  let priorClose: number | null = null;
  let sameDayOpen: number | null = null;
  for (const bar of dailyBars) {
    const barDay = kstDay(bar.t);
    if (barDay < day && barDay > priorDay && bar.c > 0) {
      priorDay = barDay;
      priorClose = bar.c;
    } else if (barDay === day && bar.o > 0) {
      sameDayOpen = bar.o;
    }
  }
  return priorClose ?? sameDayOpen;
}

function collectMinuteBars(minutePage: BarsPage): Bar[] {
  const combined: Bar[] = [...minutePage.bars];
  if (minutePage.current !== null) {
    const last = combined.at(-1);
    if (last && last.t === minutePage.current.t) {
      combined[combined.length - 1] = minutePage.current;
    } else {
      combined.push(minutePage.current);
    }
  }
  return combined;
}

export function buildIntradaySeries(
  minutePage: BarsPage | null,
  dailyPage: BarsPage | null,
  quote?: Quote | null,
): SeriesIntradayData | null {
  const minuteBars = minutePage ? collectMinuteBars(minutePage) : [];
  let targetDay = Number.NEGATIVE_INFINITY;
  for (const bar of minuteBars) {
    const d = kstDay(bar.t);
    if (d > targetDay) targetDay = d;
  }
  const hasUsableQuote = quote !== undefined && quote !== null && quote.price > 0;
  if (hasUsableQuote) {
    const quoteDay = kstDay(quote.t);
    if (quoteDay > targetDay) targetDay = quoteDay;
  }
  if (!Number.isFinite(targetDay)) return null;

  const dayBars = minuteBars.filter((bar) => kstDay(bar.t) === targetDay);
  const dailyBars = dailyPage ? collectMinuteBars(dailyPage) : [];
  const baseFromDailyOrQuote = pickBaseClose(dailyBars, targetDay, hasUsableQuote ? quote : null);
  const base = baseFromDailyOrQuote ?? (dayBars[0] && dayBars[0].o > 0 ? dayBars[0].o : null);
  if (base === null || base <= 0) return null;

  const byMinute = new Map<number, number>();
  for (const bar of dayBars) {
    if (bar.c > 0) byMinute.set(kstMinuteOfDay(bar.t), bar.c);
  }
  if (hasUsableQuote && kstDay(quote.t) === targetDay) {
    const quoteMinute = kstMinuteOfDay(quote.t);
    const maxExisting = byMinute.size > 0 ? Math.max(...byMinute.keys()) : Number.NEGATIVE_INFINITY;
    if (quoteMinute >= maxExisting) {
      byMinute.set(quoteMinute, quote.price);
    }
  }
  if (byMinute.size === 0) return null;

  const sortedMinutes = [...byMinute.keys()].sort((a, b) => a - b);
  const points: IntradayPoint[] = sortedMinutes.map((minute) => {
    const close = byMinute.get(minute)!;
    const change = close - base;
    const pct = (change / base) * 100;
    return { minute, close, change, pct };
  });
  const last = points.at(-1)!;
  return {
    day: targetDay,
    dayLabel: formatMonthDay(targetDay),
    base,
    points,
    lastPrice: last.close,
    lastChange: last.change,
    lastPct: last.pct,
    latestMinute: last.minute,
  };
}

export function pointAtOrBefore(points: readonly IntradayPoint[], minute: number): IntradayPoint | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.minute <= minute) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? points[best]! : points[0]!;
}

export function formatSignedPct(pct: number): string {
  const fixed = Math.abs(pct).toFixed(2);
  if (fixed === "0.00") return "0.00%";
  return pct > 0 ? `+${fixed}%` : `-${fixed}%`;
}

export function formatSignedChange(change: number): string {
  const fixed = Math.abs(change).toFixed(2);
  if (fixed === "0.00") return "0.00";
  return change > 0 ? `+${fixed}` : `-${fixed}`;
}

export function formatIndexPrice(price: number): string {
  return price.toLocaleString("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
