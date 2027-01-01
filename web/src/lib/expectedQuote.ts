import type { Quote } from "../api/generated/Quote";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { kstDay, kstDayStart } from "./kst";
import { secondOfKstDay, sessionSchedule, type TradingHoursByDate, tradingHoursForTime } from "./marketSession";

export interface ExpectedPrice {
  readonly price: number;
  readonly previousClose: number;
  readonly t: UnixSeconds;
}

interface PricedAt {
  readonly atMs: number;
  readonly price: number;
  readonly previousClose: number;
}

export const expectedPriceOf = ({ atMs, price, previousClose }: PricedAt): ExpectedPrice | null => (price > 0 ? { price, previousClose, t: Math.floor(atMs / 1000) } : null);

export const newerExpected = <Known extends ExpectedPrice>(next: ExpectedPrice, known: Known | null | undefined): ExpectedPrice | Known => (known != null && known.t > next.t ? known : next);

type ClosedAt = Pick<PricedAt, "atMs" | "previousClose">;

const dayOfMs = (atMs: number): number => kstDay(Math.floor(atMs / 1000));

export function keptPreviousClose(next: ClosedAt, held: ClosedAt | null): number {
  if (next.previousClose > 0 || held === null || dayOfMs(held.atMs) !== dayOfMs(next.atMs)) return next.previousClose;
  return held.previousClose;
}

export interface ExpectedQuoteContext {
  readonly venue: Venue;
  readonly nxtEnabled: boolean | undefined;
  readonly tradingHours: TradingHoursByDate | undefined;
  readonly now: UnixSeconds;
}

const tradesOnlyOnKrx = ({ venue, nxtEnabled }: ExpectedQuoteContext): boolean => nxtEnabled === false || venue === "krx";

const lastTradeBound = ({ t, volume, source }: Quote): UnixSeconds => (source === "polled" && volume === 0 ? kstDayStart(t) : t);

function replacesLastTrade(tradedAt: UnixSeconds, expectedAt: UnixSeconds, context: ExpectedQuoteContext): boolean {
  if (expectedAt <= tradedAt) return false;
  const schedule = sessionSchedule(tradingHoursForTime(expectedAt, context.tradingHours));
  const second = secondOfKstDay(expectedAt);
  const dayStart = kstDayStart(expectedAt);
  if (second >= schedule.closingAuctionStart) return second < schedule.closingAuctionMaxEnd && tradedAt < dayStart + schedule.regularClose;
  const openingStart = tradesOnlyOnKrx(context) ? schedule.openingAuctionReady : schedule.combinedOpeningAuctionStart;
  return second >= openingStart && tradedAt < dayStart + schedule.regularOpen;
}

function fromPastAuction(expectedAt: UnixSeconds, { now, tradingHours }: ExpectedQuoteContext): boolean {
  if (kstDay(expectedAt) !== kstDay(now)) return true;
  const { closingAuctionStart } = sessionSchedule(tradingHoursForTime(now, tradingHours));
  return secondOfKstDay(now) >= closingAuctionStart && secondOfKstDay(expectedAt) < closingAuctionStart;
}

function previousCloseAt(traded: Quote, tradedAt: UnixSeconds, at: UnixSeconds, context: ExpectedQuoteContext): number | null {
  const { tradingHours } = context;
  const regularOpen = kstDayStart(at) + sessionSchedule(tradingHoursForTime(at, tradingHours)).regularOpen;
  if (tradesOnlyOnKrx(context) && tradedAt < regularOpen) return traded.price;
  if (kstDay(tradedAt) === kstDay(at)) return traded.price - traded.change;
  return secondOfKstDay(tradedAt) < sessionSchedule(tradingHoursForTime(tradedAt, tradingHours)).closingAuctionMaxEnd ? traded.price : null;
}

export function quoteAtExpected(traded: Quote, expected: ExpectedPrice, context: ExpectedQuoteContext): Quote | null {
  const tradedAt = lastTradeBound(traded);
  if (context.venue === "nxt" || fromPastAuction(expected.t, context) || !replacesLastTrade(tradedAt, expected.t, context)) return null;
  const previousClose = expected.previousClose > 0 ? expected.previousClose : previousCloseAt(traded, tradedAt, expected.t, context);
  if (previousClose === null || !(previousClose > 0)) return null;
  const change = expected.price - previousClose;
  return { ...traded, price: expected.price, change, changeRate: (change / previousClose) * 100, t: expected.t, source: "expected" };
}

export const isExpectedQuote = (quote: Pick<Quote, "source"> | null | undefined): boolean => quote?.source === "expected";

export interface SavedPrice {
  readonly price?: number | null;
  readonly changeRate?: number | null;
}

export interface ShownPrice {
  readonly price: number | null;
  readonly changeRate: number | null;
  readonly expected: boolean;
}

export const shownPriceOf = (quote: Quote | null | undefined, saved?: SavedPrice): ShownPrice => ({
  price: quote?.price ?? saved?.price ?? null,
  changeRate: quote?.changeRate ?? saved?.changeRate ?? null,
  expected: isExpectedQuote(quote),
});
