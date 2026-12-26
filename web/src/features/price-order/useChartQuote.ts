import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useFundamentals, useSymbolInfo } from "../../api/queries";
import { type PriceBounds, type TickRule, tickRuleOf } from "../../lib/tick";
import { useDaySummary } from "../../stores/daySummary";
import { useCurrentPrice, useQuotesOf } from "../price-alerts/currentPrice";
import { useLiveGate } from "../workspace/windowVisibility";

export interface ChartQuote {
  readonly last: number | null;
  readonly previousClose: number | null;
  readonly info: SymbolInfo | undefined;
  readonly bounds: PriceBounds;
  readonly rule: TickRule;
}

export function useChartQuote(code: SymbolCode, needsPreviousClose: boolean): ChartQuote {
  useQuotesOf([code]);
  const last = useCurrentPrice(code);
  const info = useSymbolInfo(code).data;
  const live = useLiveGate();
  const previousClose = useDaySummary(code, "krx", live && needsPreviousClose)?.previousClose ?? null;
  const fundamentals = useFundamentals(code).data;
  const lower = fundamentals?.lowerLimit ?? null;
  const upper = fundamentals?.upperLimit ?? null;
  const bounds = useMemo(() => ({ lower, upper }), [lower, upper]);
  const rule = tickRuleOf(info?.kind ?? null, last === null ? [] : [last]);
  return { last, previousClose, info, bounds, rule };
}
