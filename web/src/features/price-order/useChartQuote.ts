import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useFundamentals, useSymbolInfo } from "../../api/queries";
import { type PriceBounds, type TickRule, tickRuleOf } from "../../lib/tick";
import { useCurrentPrice, useQuotesOf } from "../price-alerts/currentPrice";

export interface ChartQuote {
  readonly last: number | null;
  readonly info: SymbolInfo | undefined;
  readonly bounds: PriceBounds;
  readonly rule: TickRule;
}

export function useChartQuote(code: SymbolCode): ChartQuote {
  useQuotesOf([code]);
  const last = useCurrentPrice(code);
  const info = useSymbolInfo(code).data;
  const fundamentals = useFundamentals(code).data;
  const lower = fundamentals?.lowerLimit ?? null;
  const upper = fundamentals?.upperLimit ?? null;
  const bounds = useMemo(() => ({ lower, upper }), [lower, upper]);
  const rule = tickRuleOf(info?.kind ?? null, last === null ? [] : [last]);
  return { last, info, bounds, rule };
}
