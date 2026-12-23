import { isExpectedQuote } from "./expectedQuote";
import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { kstDayStart } from "./kst";
import { DEFAULT_TRADING_HOURS, marketSession, sessionSchedule, type TradingHours } from "./marketSession";
import { isIndexCode } from "./symbol";

export const isKrxOnly = (code: SymbolCode, info: Pick<SymbolInfo, "nxtEnabled"> | undefined): boolean => info?.nxtEnabled === false && !isIndexCode(code);

export const isTradingSession = (
  now: UnixSeconds,
  closedToday: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean => marketSession(now, closedToday, hours) !== "closed";

export const openingAuctionAt = (
  now: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): UnixSeconds => kstDayStart(now) + sessionSchedule(hours).openingAuctionReady;

export const regularOpenAt = (
  now: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): UnixSeconds => kstDayStart(now) + sessionSchedule(hours).regularOpen;

export const isBeforeRegularOpen = (
  now: UnixSeconds,
  closedToday: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean => isTradingSession(now, closedToday, hours) && now < regularOpenAt(now, hours);

export function isTodayPrice(
  quote: Pick<Quote, "t" | "source">,
  receivedAt: UnixSeconds | null,
  now: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  const open = regularOpenAt(now, hours);
  if (quote.t >= open || (receivedAt !== null && receivedAt >= open)) return true;
  return isExpectedQuote(quote) && quote.t >= openingAuctionAt(now, hours);
}
