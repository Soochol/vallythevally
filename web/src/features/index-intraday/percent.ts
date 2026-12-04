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

export interface LiveMinuteBuckets {
  readonly day: number;
  readonly byMinute: ReadonlyMap<number, number>;
  readonly latestQuote: Quote;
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
  for (const bar of dailyBars) {
    const barDay = kstDay(bar.t);
    if (barDay < day && barDay > priorDay && bar.c > 0) {
      priorDay = barDay;
      priorClose = bar.c;
    }
  }
  return priorClose;
}

function collectBars(page: BarsPage): Bar[] {
  const combined: Bar[] = [...page.bars];
  if (page.current !== null) {
    const last = combined.at(-1);
    if (last && last.t === page.current.t) {
      combined[combined.length - 1] = page.current;
    } else {
      combined.push(page.current);
    }
  }
  return combined;
}

export function accumulateLiveQuote(
  prev: LiveMinuteBuckets | undefined,
  quote: Quote | null | undefined,
): LiveMinuteBuckets | undefined {
  if (!quote || quote.price <= 0) return prev;
  const day = kstDay(quote.t);
  const minute = kstMinuteOfDay(quote.t);
  if (!prev || day > prev.day) {
    return { day, byMinute: new Map([[minute, quote.price]]), latestQuote: quote };
  }
  if (day < prev.day || quote.t < prev.latestQuote.t) return prev;
  if (prev.latestQuote === quote && prev.byMinute.get(minute) === quote.price) return prev;
  const next = new Map(prev.byMinute);
  next.set(minute, quote.price);
  return { day, byMinute: next, latestQuote: quote };
}

function normalizeLive(live: Quote | LiveMinuteBuckets | null | undefined): LiveMinuteBuckets | null {
  if (!live) return null;
  if ("byMinute" in live) return live;
  return accumulateLiveQuote(undefined, live) ?? null;
}

export function buildIntradaySeries(
  minutePage: BarsPage | null,
  dailyPage: BarsPage | null,
  live?: Quote | LiveMinuteBuckets | null,
): SeriesIntradayData | null {
  const minuteBars = minutePage ? collectBars(minutePage) : [];
  let targetDay = Number.NEGATIVE_INFINITY;
  for (const bar of minuteBars) {
    const d = kstDay(bar.t);
    if (d > targetDay) targetDay = d;
  }
  const liveBuckets = normalizeLive(live);
  if (liveBuckets && liveBuckets.day > targetDay) {
    targetDay = liveBuckets.day;
  }
  if (!Number.isFinite(targetDay)) return null;

  const dayBars = minuteBars.filter((bar) => kstDay(bar.t) === targetDay);
  const dailyBars = dailyPage ? collectBars(dailyPage) : [];
  const base = pickBaseClose(dailyBars, targetDay, liveBuckets?.latestQuote ?? null);
  if (base === null || base <= 0) return null;

  const byMinute = new Map<number, number>();
  for (const bar of dayBars) {
    if (bar.c > 0) byMinute.set(kstMinuteOfDay(bar.t), bar.c);
  }
  if (liveBuckets && liveBuckets.day === targetDay) {
    const maxBarMinute = byMinute.size > 0 ? Math.max(...byMinute.keys()) : Number.NEGATIVE_INFINITY;
    for (const [minute, price] of liveBuckets.byMinute) {
      if (price > 0 && minute >= maxBarMinute) {
        byMinute.set(minute, price);
      }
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
