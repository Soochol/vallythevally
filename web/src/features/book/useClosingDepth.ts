import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { askUntilSettled, type Received, receivedAfterGiveUp, receivedFrom } from "../../api/received";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { kstDay, kstIsoDate } from "../../lib/kst";
import { DEFAULT_TRADING_HOURS, sessionSchedule, type TradingHours, tradingHoursForTime } from "../../lib/marketSession";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { fetchQuoteDepth } from "../../chart/quotes/quoteMinutes";
import { awaitsOpeningDepth, type BookState, krxOnlyBook, lastDepthUntil, needsClosingDepth } from "./bookModel";
import { closingBookNote, regularCloseOf } from "./sessionWindows";
import type { BookFeed } from "./useBookFeed";

function isSettled(
  received: Received<QuoteDepthPage>,
  closeAt: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  if (!received.data.available) return true;
  const day = kstDay(closeAt);
  const point = lastDepthUntil(received.data.points, closeAt);
  if (point === null) return receivedAfterGiveUp(received, day, hours);
  return point.t >= closeAt || receivedFrom(received.receivedAt, day, sessionSchedule(hours).closeMinuteBookReady);
}

const closingDepthQuery = (
  code: SymbolCode,
  venue: Venue,
  kstDate: string,
  closeAt: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
) => ({
  queryKey: ["quote-depth-close", code, venue, kstDate, closeAt] as const,
  ...askUntilSettled(
    (signal) => fetchQuoteDepth({ symbol: code, venue, period: "1m", variant: "close" }, { from: kstDate, to: kstDate }, signal),
    (received) => isSettled(received, closeAt, hours),
  ),
  select: (received: Received<QuoteDepthPage>) => lastDepthUntil(received.data.points, closeAt),
});

function useClosingDepth(
  code: SymbolCode,
  venue: Venue,
  now: UnixSeconds,
  wanted: boolean,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): QuoteDepthPoint | null {
  const query = closingDepthQuery(code, venue, kstIsoDate(now), regularCloseOf(now, hours), hours);
  return useQuery({ ...query, enabled: wanted }).data ?? null;
}

export interface ClosingBookInput {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly feed: Pick<BookFeed, "book" | "closingDepth">;
  readonly nxtEnabled: boolean | undefined;
  readonly fetchEnabled: boolean;
  readonly showNote: boolean;
}

export interface ClosingBookState {
  readonly book: BookState;
  readonly closingNote: string | null;
  readonly awaitingOpening: boolean;
}

export function useClosingBook({
  code,
  venue,
  feed,
  nxtEnabled,
  fetchEnabled,
  showNote,
}: ClosingBookInput): ClosingBookState {
  const nowSeconds = useMarketSessionSeconds(fetchEnabled, false);
  const closedToday = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const hours = tradingHoursForTime(nowSeconds, tradingHours);
  const nxtUnsupported = nxtEnabled === false;
  const servedDepth = useClosingDepth(
    code,
    venue,
    nowSeconds,
    fetchEnabled && nxtUnsupported && needsClosingDepth(feed.book, feed.closingDepth, nowSeconds, hours),
    hours,
  );
  const resolvedBook = useMemo(
    () => (nxtUnsupported ? krxOnlyBook(feed.book, feed.closingDepth, servedDepth, nowSeconds, closedToday, hours) : feed.book),
    [nxtUnsupported, feed.book, feed.closingDepth, servedDepth, nowSeconds, closedToday, hours],
  );
  const closingNote =
    showNote && nxtUnsupported && resolvedBook.phase !== "empty"
      ? closingBookNote(resolvedBook.view.depthAt, nowSeconds, false, hours)
      : null;
  const awaitingOpening = nxtUnsupported && awaitsOpeningDepth(feed.book, resolvedBook, nowSeconds, closedToday, hours);
  return { book: resolvedBook, closingNote, awaitingOpening };
}
