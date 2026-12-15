import { useQuery } from "@tanstack/react-query";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { kstDay, kstIsoDate } from "../../lib/kst";
import { clockSec } from "../../stores/expectedHistory";
import { fetchQuoteDepth } from "../../chart/quotes/quoteMinutes";
import { lastDepthUntil } from "./bookModel";
import { type Received, receiveNow, receivedAfterGiveUp, receivedFrom } from "./received";
import { regularCloseOf } from "./sessionWindows";

export const CLOSING_DEPTH_RETRY_MS = 30_000;

const CLOSE_MINUTE_BOOK_PUBLISHED = clockSec(15, 32);

function isSettled(received: Received<QuoteDepthPage> | undefined, closeAt: UnixSeconds): boolean {
  if (received === undefined) return false;
  const day = kstDay(closeAt);
  const point = lastDepthUntil(received.data.points, closeAt);
  if (point === null) return receivedAfterGiveUp(received, day);
  return point.t >= closeAt || receivedFrom(received.receivedAt, day, CLOSE_MINUTE_BOOK_PUBLISHED);
}

export const closingDepthQuery = (code: SymbolCode, venue: Venue, kstDate: string, closeAt: UnixSeconds) => ({
  queryKey: ["quote-depth-close", code, venue, kstDate] as const,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<Received<QuoteDepthPage>> =>
    receiveNow(() => fetchQuoteDepth({ symbol: code, venue, period: "1m", variant: "close" }, { from: kstDate, to: kstDate }, signal)),
  select: (received: Received<QuoteDepthPage>) => lastDepthUntil(received.data.points, closeAt),
  refetchInterval: (query: { state: { data?: Received<QuoteDepthPage> } }) => (isSettled(query.state.data, closeAt) ? (false as const) : CLOSING_DEPTH_RETRY_MS),
  staleTime: (query: { state: { data?: Received<QuoteDepthPage> } }) => (isSettled(query.state.data, closeAt) ? Infinity : 0),
  retry: false,
});

export function useClosingDepth(code: SymbolCode, venue: Venue, now: UnixSeconds, wanted: boolean): QuoteDepthPoint | null {
  const query = closingDepthQuery(code, venue, kstIsoDate(now), regularCloseOf(now));
  return useQuery({ ...query, enabled: wanted }).data ?? null;
}
