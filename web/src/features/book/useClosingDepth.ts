import { useQuery } from "@tanstack/react-query";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { kstIsoDate } from "../../lib/kst";
import { fetchQuoteDepth } from "../../chart/quotes/quoteMinutes";
import { lastDepthUntil } from "./bookModel";
import { regularCloseOf } from "./sessionWindows";

export const CLOSING_DEPTH_RETRY_MS = 30_000;

export const closingDepthQuery = (code: SymbolCode, venue: Venue, kstDate: string, closeAt: UnixSeconds) => ({
  queryKey: ["quote-depth-close", code, venue, kstDate] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchQuoteDepth({ symbol: code, venue, period: "1m", variant: "close" }, { from: kstDate, to: kstDate }, signal),
  select: (page: QuoteDepthPage) => lastDepthUntil(page.points, closeAt),
  refetchInterval: (query: { state: { data?: QuoteDepthPage } }) =>
    query.state.data !== undefined && lastDepthUntil(query.state.data.points, closeAt) !== null ? (false as const) : CLOSING_DEPTH_RETRY_MS,
  staleTime: Infinity,
  retry: false,
});

export function useClosingDepth(code: SymbolCode, venue: Venue, now: UnixSeconds, wanted: boolean): QuoteDepthPoint | null {
  const query = closingDepthQuery(code, venue, kstIsoDate(now), regularCloseOf(now));
  return useQuery({ ...query, enabled: wanted }).data ?? null;
}
