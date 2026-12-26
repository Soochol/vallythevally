import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { daySummaryQueryKey, fetchDaySummary } from "../api/userData";
import { isIndexCode } from "../lib/symbol";
import { DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS } from "./daySummary";
import { useVenueTrade } from "./liveExpected";
import { quoteBook } from "./realtime";
import { useWatchQuote } from "./watchQuote";

const positive = (price: number | null | undefined): number | null => (price != null && price > 0 ? price : null);

function useIndexPreviousClose(code: SymbolCode, enabled: boolean): number | null {
  const { quote } = useWatchQuote(code);
  useEffect(() => (enabled ? quoteBook.lease([code]) : undefined), [code, enabled]);
  return enabled && quote !== undefined ? positive(quote.price - quote.change) : null;
}

function useStockPreviousClose(code: SymbolCode, venue: Venue, enabled: boolean): number | null {
  const traded = positive(useVenueTrade(code, venue, enabled)?.previousClose);
  const awaitsTrade = enabled && traded === null;
  const { data } = useQuery({
    queryKey: daySummaryQueryKey(code, venue),
    queryFn: ({ signal }) => fetchDaySummary(code, venue, signal),
    enabled: awaitsTrade,
    staleTime: DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS,
    refetchInterval: DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS,
  });
  return awaitsTrade ? positive(data?.previousClose) : traded;
}

export function useQuotePreviousClose(code: SymbolCode, venue: Venue, enabled: boolean): number | null {
  const isIndex = isIndexCode(code);
  const index = useIndexPreviousClose(code, enabled && isIndex);
  const stock = useStockPreviousClose(code, venue, enabled && !isIndex);
  return isIndex ? index : stock;
}
