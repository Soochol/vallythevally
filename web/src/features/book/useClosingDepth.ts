import { useQuery } from "@tanstack/react-query";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { askUntilSettled, type Received, receivedAfterGiveUp, receivedFrom } from "../../api/received";
import { kstDay, kstIsoDate } from "../../lib/kst";
import { CLOSE_MINUTE_BOOK_READY_SECOND } from "../../lib/marketSession";
import { fetchQuoteDepth } from "../../chart/quotes/quoteMinutes";
import { lastDepthUntil } from "./bookModel";
import { regularCloseOf } from "./sessionWindows";

function isSettled(received: Received<QuoteDepthPage>, closeAt: UnixSeconds): boolean {
  const day = kstDay(closeAt);
  const point = lastDepthUntil(received.data.points, closeAt);
  if (point === null) return receivedAfterGiveUp(received, day);
  return point.t >= closeAt || receivedFrom(received.receivedAt, day, CLOSE_MINUTE_BOOK_READY_SECOND);
}

export const closingDepthQuery = (code: SymbolCode, venue: Venue, kstDate: string, closeAt: UnixSeconds) => ({
  queryKey: ["quote-depth-close", code, venue, kstDate] as const,
  ...askUntilSettled(
    (signal) => fetchQuoteDepth({ symbol: code, venue, period: "1m", variant: "close" }, { from: kstDate, to: kstDate }, signal),
    (received) => isSettled(received, closeAt),
  ),
  select: (received: Received<QuoteDepthPage>) => lastDepthUntil(received.data.points, closeAt),
});

export function useClosingDepth(code: SymbolCode, venue: Venue, now: UnixSeconds, wanted: boolean): QuoteDepthPoint | null {
  const query = closingDepthQuery(code, venue, kstIsoDate(now), regularCloseOf(now));
  return useQuery({ ...query, enabled: wanted }).data ?? null;
}
