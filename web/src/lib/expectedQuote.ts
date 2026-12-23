import type { Quote } from "../api/generated/Quote";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { kstDay, kstDayStart } from "./kst";
import { secondOfKstDay, sessionSchedule, type TradingHoursByDate, tradingHoursForTime } from "./marketSession";

export interface ExpectedPrice {
  readonly price: number;
  readonly t: UnixSeconds;
}

export interface ExpectedQuoteContext {
  readonly venue: Venue;
  readonly nxtEnabled: boolean | undefined;
  readonly tradingHours: TradingHoursByDate | undefined;
}

function replacesLastTrade(tradedAt: UnixSeconds, expectedAt: UnixSeconds, { nxtEnabled, tradingHours }: ExpectedQuoteContext): boolean {
  if (expectedAt <= tradedAt) return false;
  const schedule = sessionSchedule(tradingHoursForTime(expectedAt, tradingHours));
  const second = secondOfKstDay(expectedAt);
  const dayStart = kstDayStart(expectedAt);
  if (second >= schedule.closingAuctionStart) return second < schedule.closingAuctionMaxEnd && tradedAt < dayStart + schedule.regularClose;
  const openingStart = nxtEnabled === false ? schedule.openingAuctionReady : schedule.combinedOpeningAuctionStart;
  return second >= openingStart && tradedAt < dayStart + schedule.regularOpen;
}

function previousCloseAt(traded: Quote, at: UnixSeconds, { venue, nxtEnabled, tradingHours }: ExpectedQuoteContext): number | null {
  const regularOpen = kstDayStart(at) + sessionSchedule(tradingHoursForTime(at, tradingHours)).regularOpen;
  const tradesOnlyOnKrx = nxtEnabled === false || venue === "krx";
  if (tradesOnlyOnKrx && traded.t < regularOpen) return traded.price;
  if (kstDay(traded.t) === kstDay(at)) return traded.price - traded.change;
  return secondOfKstDay(traded.t) < sessionSchedule(tradingHoursForTime(traded.t, tradingHours)).closingAuctionMaxEnd ? traded.price : null;
}

export function quoteAtExpected(traded: Quote, expected: ExpectedPrice, context: ExpectedQuoteContext): Quote | null {
  if (context.venue === "nxt" || !replacesLastTrade(traded.t, expected.t, context)) return null;
  const previousClose = previousCloseAt(traded, expected.t, context);
  if (previousClose === null || !(previousClose > 0)) return null;
  const change = expected.price - previousClose;
  return { ...traded, price: expected.price, change, changeRate: (change / previousClose) * 100, t: expected.t, source: "expected" };
}
