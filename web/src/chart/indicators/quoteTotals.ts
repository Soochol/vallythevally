import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { QuoteTotalPoint } from "../../api/generated/QuoteTotalPoint";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatEokAmount, formatVolume } from "../../lib/format";
import { minutePeriodMinutes } from "../../lib/symbol";
import type { QuoteTotalsUnit } from "./kinds";

export const QUOTE_TURNOVER_WINDOW_MINUTES = 20;

export type QuoteTotalSide = "ask" | "bid";

const oneDecimal = new Intl.NumberFormat("ko-KR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

export function periodMinutes(period: Period): number {
  return minutePeriodMinutes(period) ?? 1;
}

export function turnoverWindowBars(period: Period): number {
  return Math.max(1, Math.ceil(QUOTE_TURNOVER_WINDOW_MINUTES / periodMinutes(period)));
}

export function barTurnoverPerMinute(bar: Bar, periodMin: number): number {
  if (bar.v <= 0 || periodMin <= 0) return 0;
  return (bar.v * ((bar.h + bar.l + bar.c) / 3)) / periodMin;
}

export function buildAvgTurnoverPerMin(bars: readonly Bar[], period: Period): Float64Array {
  const out = new Float64Array(bars.length);
  if (bars.length === 0) return out;
  const periodMin = periodMinutes(period);
  const window = turnoverWindowBars(period);
  const perBar = new Float64Array(bars.length);
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    const cur = barTurnoverPerMinute(bars[i]!, periodMin);
    perBar[i] = cur;
    sum += cur;
    if (i >= window) sum -= perBar[i - window]!;
    const count = i + 1 < window ? i + 1 : window;
    out[i] = sum / count;
  }
  return out;
}

export function avgTurnoverPerMinAt(bars: readonly Bar[], index: number, period: Period): number {
  if (index < 0 || index >= bars.length) return 0;
  const periodMin = periodMinutes(period);
  const window = turnoverWindowBars(period);
  const start = Math.max(0, index - window + 1);
  let sum = 0;
  for (let i = start; i <= index; i++) {
    sum += barTurnoverPerMinute(bars[i]!, periodMin);
  }
  return sum / (index - start + 1);
}

export function barIndexAt(bars: readonly Bar[], t: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const midT = bars[mid]!.t;
    if (midT === t) return mid;
    if (midT < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

export function quoteTotalDensity(bandWon: number, spanPpm: number): number | null {
  if (spanPpm <= 0) return null;
  return bandWon / (spanPpm / 10_000);
}

export function quoteTotalValue(
  unit: QuoteTotalsUnit,
  side: QuoteTotalSide,
  pt: QuoteTotalPoint,
  avgTurnoverPerMin?: number,
): number | null {
  switch (unit) {
    case "shares":
      return side === "ask" ? pt.ask : pt.bid;
    case "won":
      return side === "ask" ? pt.askWon : pt.bidWon;
    case "density":
      return side === "ask"
        ? quoteTotalDensity(pt.askBandWon, pt.askSpanPpm)
        : quoteTotalDensity(pt.bidBandWon, pt.bidSpanPpm);
    case "turnover": {
      if (avgTurnoverPerMin === undefined || !(avgTurnoverPerMin > 0)) return null;
      const density = side === "ask"
        ? quoteTotalDensity(pt.askBandWon, pt.askSpanPpm)
        : quoteTotalDensity(pt.bidBandWon, pt.bidSpanPpm);
      if (density === null) return null;
      return density / avgTurnoverPerMin;
    }
  }
}

export function netQuoteTotal(unit: QuoteTotalsUnit, pt: QuoteTotalPoint, avgTurnoverPerMin?: number): number | null {
  const bid = quoteTotalValue(unit, "bid", pt, avgTurnoverPerMin);
  const ask = quoteTotalValue(unit, "ask", pt, avgTurnoverPerMin);
  return bid === null || ask === null ? null : bid - ask;
}

export function formatNetQuoteTotal(unit: QuoteTotalsUnit, value: number | null): string {
  if (value === null || value === 0) return formatQuoteTotalValue(unit, value);
  return `${value > 0 ? "+" : "−"}${formatQuoteTotalValue(unit, Math.abs(value))}`;
}

export function formatQuoteTotalValue(unit: QuoteTotalsUnit, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  switch (unit) {
    case "shares":
      return formatVolume(value);
    case "won":
      return formatEokAmount(value);
    case "density":
      return `${formatEokAmount(value)}/1%`;
    case "turnover":
      return `${oneDecimal.format(value)}분/1%`;
  }
}

export type QuoteRatioReading =
  | { readonly kind: "value"; readonly ratio: number }
  | { readonly kind: "noBid" }
  | { readonly kind: "noAsk" }
  | { readonly kind: "empty" };

export function readQuoteRatio(pt: Pick<QuoteTotalPoint, "ask" | "bid"> | undefined): QuoteRatioReading {
  if (!pt || (pt.ask <= 0 && pt.bid <= 0)) return { kind: "empty" };
  if (pt.bid <= 0) return { kind: "noBid" };
  if (pt.ask <= 0) return { kind: "noAsk" };
  return { kind: "value", ratio: pt.ask / pt.bid };
}

export function quoteRatioValue(pt: Pick<QuoteTotalPoint, "ask" | "bid">): number | null {
  const reading = readQuoteRatio(pt);
  return reading.kind === "value" ? reading.ratio : null;
}

export function formatQuoteRatio(ratio: number): string {
  return `${ratio.toFixed(2)}배`;
}
