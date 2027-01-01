import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { kstDay } from "../../lib/kst";
import {
  afterHoursWindows,
  DEFAULT_TRADING_HOURS,
  sessionSchedule,
  type TradingHours,
  tradingHoursForTime,
} from "../../lib/marketSession";
import { type AuctionMarket, callAuctionAt, isKrxAuctionInCombined, notBeforeKrxClose } from "../../lib/callAuction";
import { isTradingDay, isTradingNow, type TradingCalendar } from "../../lib/tradingCalendar";
import { secondOfDay } from "../../feed/tradeTape";

export interface ExpectedFill {
  readonly price: number;
  readonly qty: number;
}

export interface SecondRange {
  readonly from: number;
  readonly until: number;
}

export interface AfterHoursTotals {
  readonly t: UnixSeconds;
  readonly askQty: number;
  readonly bidQty: number;
}

export function afterHoursCloseRanges(hours: TradingHours = DEFAULT_TRADING_HOURS): Readonly<Record<AfterHoursSession, SecondRange>> {
  const windows = afterHoursWindows(hours);
  return {
    pre: { from: windows.preFrom, until: windows.preDisplayUntil },
    post: { from: windows.postFrom, until: windows.postDisplayUntil },
  };
}

export function afterHoursClockSession(time: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): AfterHoursSession | null {
  const second = secondOfDay(time);
  const { pre, post } = afterHoursCloseRanges(hours);
  if (second >= pre.from && second < pre.until) return "pre";
  if (second >= post.from && second < post.until) return "post";
  return null;
}

export const afterHoursSessionAt = (time: UnixSeconds, calendar: TradingCalendar): AfterHoursSession | null =>
  isTradingDay(kstDay(time), calendar) ? afterHoursClockSession(time, tradingHoursForTime(time, calendar.tradingHours)) : null;

export function isRegularSession(time: UnixSeconds, calendar: TradingCalendar): boolean {
  const schedule = sessionSchedule(tradingHoursForTime(time, calendar.tradingHours));
  const second = secondOfDay(time);
  return isTradingNow(time, calendar) && second >= schedule.regularOpen && second < schedule.closingAuctionStart;
}

export function visibleExpected(
  frameTime: UnixSeconds | null,
  now: UnixSeconds,
  expected: ExpectedFill | null,
  vi: (Pick<ViState, "active" | "triggeredAt"> & { readonly market?: ViState["market"] }) | null,
  market: AuctionMarket,
): ExpectedFill | null {
  if (frameTime === null || expected === null || !(expected.price > 0) || kstDay(frameTime) !== kstDay(now)) return null;
  const { venue, krxClosedAt, calendar } = market;
  if (
    vi?.active &&
    (vi.triggeredAt === null || frameTime >= vi.triggeredAt) &&
    !(venue === "combined" && vi.market === "nxt" && isKrxAuctionInCombined(frameTime, krxClosedAt, calendar))
  ) {
    return expected;
  }
  const frameAuction = callAuctionAt(frameTime, market);
  return frameAuction !== null && frameAuction.kind === callAuctionAt(notBeforeKrxClose(now, krxClosedAt), market)?.kind ? expected : null;
}

export const tradesAlongsideNxt = (venue: Venue, nxtEnabled: boolean | null): boolean => venue === "nxt" || (venue === "combined" && nxtEnabled === true);

export function visibleAfterHours(
  totals: AfterHoursTotals | null,
  now: UnixSeconds,
  venue: Venue,
  nxtEnabled: boolean,
  calendar: TradingCalendar,
): AfterHoursTotals | null {
  if (totals === null || tradesAlongsideNxt(venue, nxtEnabled) || kstDay(totals.t) !== kstDay(now)) return null;
  const session = afterHoursSessionAt(totals.t, calendar);
  return session !== null && session === afterHoursSessionAt(now, calendar) ? totals : null;
}
