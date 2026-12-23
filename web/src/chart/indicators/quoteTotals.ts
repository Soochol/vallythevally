import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { QuoteTotalPoint } from "../../api/generated/QuoteTotalPoint";
import { formatEokAmount, formatVolume } from "../../lib/format";
import { minutePeriodMinutes } from "../../lib/symbol";
import type { QuoteTotalsUnit } from "./kinds";

export const QUOTE_TURNOVER_WINDOW_MINUTES = 20;

export type QuoteTotalSide = "ask" | "bid";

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

export function quoteTotalValue(unit: QuoteTotalsUnit, side: QuoteTotalSide, pt: QuoteTotalPoint): number {
  switch (unit) {
    case "shares":
      return side === "ask" ? pt.ask : pt.bid;
    case "won":
      return side === "ask" ? pt.askWon : pt.bidWon;
  }
}

export function netQuoteTotal(unit: QuoteTotalsUnit, pt: QuoteTotalPoint): number {
  return quoteTotalValue(unit, "ask", pt) - quoteTotalValue(unit, "bid", pt);
}

export function formatNetQuoteTotal(unit: QuoteTotalsUnit, value: number): string {
  if (value === 0) return formatQuoteTotalValue(unit, value);
  return `${value > 0 ? "+" : "−"}${formatQuoteTotalValue(unit, Math.abs(value))}`;
}

export function formatQuoteTotalValue(unit: QuoteTotalsUnit, value: number): string {
  switch (unit) {
    case "shares":
      return formatVolume(value);
    case "won":
      return formatEokAmount(value);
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
