import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { kstDayStart } from "./kst";
import { marketSession, OPENING_AUCTION_READY_SECOND, REGULAR_OPEN_SECOND, secondOfKstDay } from "./marketSession";
import { isIndexCode } from "./symbol";

export interface ExpectedOpening {
  readonly price: number;
  readonly t: UnixSeconds;
}

export const isKrxOnly = (code: SymbolCode, info: Pick<SymbolInfo, "nxtEnabled"> | undefined): boolean => info?.nxtEnabled === false && !isIndexCode(code);

export const isTradingSession = (now: UnixSeconds, closedToday: boolean | undefined): boolean => marketSession(now, closedToday) !== "closed";

export const openingAuctionAt = (now: UnixSeconds): UnixSeconds => kstDayStart(now) + OPENING_AUCTION_READY_SECOND;

export const regularOpenAt = (now: UnixSeconds): UnixSeconds => kstDayStart(now) + REGULAR_OPEN_SECOND;

export const isBeforeRegularOpen = (now: UnixSeconds, closedToday: boolean | undefined): boolean => isTradingSession(now, closedToday) && now < regularOpenAt(now);

export function isOpeningAuction(now: UnixSeconds): boolean {
  const second = secondOfKstDay(now);
  return second >= OPENING_AUCTION_READY_SECOND && second < REGULAR_OPEN_SECOND;
}

export function isTodayPrice(quote: Pick<Quote, "t" | "source">, receivedAt: UnixSeconds | null, now: UnixSeconds): boolean {
  const open = regularOpenAt(now);
  if (quote.t >= open || (receivedAt !== null && receivedAt >= open)) return true;
  return quote.source === "expected" && quote.t >= openingAuctionAt(now);
}

export function expectedOpeningQuote(held: Quote, expected: ExpectedOpening): Quote | null {
  const previousClose = held.source === "expected" ? held.price - held.change : held.price;
  if (!(previousClose > 0)) return null;
  const change = expected.price - previousClose;
  return { ...held, price: expected.price, change, changeRate: (change / previousClose) * 100, t: expected.t, source: "expected" };
}
