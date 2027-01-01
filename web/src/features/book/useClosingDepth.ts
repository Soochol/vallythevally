import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import { askUntilSettled, type Received } from "../../api/received";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { kstIsoDateOf } from "../../lib/kst";
import { tradingHoursForTime } from "../../lib/marketSession";
import { fetchQuoteDepth } from "../../chart/quotes/quoteMinutes";
import { awaitsOpeningDepth, type BookState, closingBook, lastDepthUntil, needsClosingDepth } from "./bookModel";
import { closingBookNote, type ClosingSession, closingSessionOf } from "./closingSession";
import type { BookFeed } from "./useBookFeed";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { useTradingCalendar } from "../../stores/tradingCalendar";

const BOOK_READY_AFTER_SECONDS = 2 * 60;
const GIVE_UP_AFTER_SECONDS = 30 * 60;

function isSettled({ data, receivedAt }: Received<QuoteDepthPage>, { closeAt, completeFrom }: ClosingSession): boolean {
  if (!data.available) return true;
  const point = lastDepthUntil(data.points, closeAt);
  if (point === null) return receivedAt >= closeAt + GIVE_UP_AFTER_SECONDS;
  return (completeFrom === closeAt && point.t >= closeAt) || receivedAt >= closeAt + BOOK_READY_AFTER_SECONDS;
}

const closingDepthQuery = (code: SymbolCode, venue: Venue, session: ClosingSession) => {
  const date = kstIsoDateOf(session.day);
  return {
    queryKey: ["quote-depth-close", code, venue, date, session.closeAt] as const,
    ...askUntilSettled(
      (signal) => fetchQuoteDepth({ symbol: code, venue, period: "1m", variant: "close" }, { from: date, to: date }, signal),
      (received) => isSettled(received, session),
    ),
    select: (received: Received<QuoteDepthPage>) => lastDepthUntil(received.data.points, session.closeAt),
  };
};

function useClosingDepth(code: SymbolCode, venue: Venue, session: ClosingSession, wanted: boolean): QuoteDepthPoint | null {
  return useQuery({ ...closingDepthQuery(code, venue, session), enabled: wanted }).data ?? null;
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
  const calendar = useTradingCalendar();
  const closedToday = useServerMarketClosed();
  const known = nxtEnabled !== undefined;
  const session = useMemo(() => closingSessionOf(nowSeconds, calendar, venue, nxtEnabled === true), [nowSeconds, calendar, venue, nxtEnabled]);
  const kept = feed.closingDepth[session.cut];
  const servedDepth = useClosingDepth(code, venue, session, fetchEnabled && known && needsClosingDepth(feed.book, kept, nowSeconds, session));
  const resolvedBook = useMemo(
    () => (known ? closingBook(feed.book, kept, servedDepth, nowSeconds, session) : feed.book),
    [known, feed.book, kept, servedDepth, nowSeconds, session],
  );
  const closingNote = showNote && known && resolvedBook.phase !== "empty" ? closingBookNote(resolvedBook.view.depthAt, nowSeconds, session) : null;
  const awaitingOpening =
    nxtEnabled === false &&
    awaitsOpeningDepth(feed.book, resolvedBook, nowSeconds, closedToday, tradingHoursForTime(nowSeconds, calendar.tradingHours));
  return { book: resolvedBook, closingNote, awaitingOpening };
}
