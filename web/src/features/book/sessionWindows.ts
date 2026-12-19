import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { kstDay, kstDayStart } from "../../lib/kst";
import { CLOSE_MINUTE_END_SECOND, DEFAULT_TRADING_HOURS, REGULAR_CLOSE_SECOND, type TradingHours } from "../../lib/marketSession";
import { isMarketOpen } from "../../lib/time";
import { activeCallAuction, clockSec, isKrxCloseFilledOnDay, isKrxCombinedCallAuction, isNxtAfterAuctionWindow } from "../../stores/expectedHistory";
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

const REGULAR_SESSION: readonly SecondRange[] = [
  { from: clockSec(9, 0), until: clockSec(15, 20) },
];

export function afterHoursCloseRanges(hours: TradingHours = DEFAULT_TRADING_HOURS): Readonly<Record<AfterHoursSession, SecondRange>> {
  return {
    pre: { from: (hours.openMinute - 30) * 60, until: (hours.openMinute - 19) * 60 },
    post: { from: hours.closeMinute * 60, until: (hours.closeMinute + 31) * 60 },
  };
}

export const AFTER_HOURS_CLOSES: Readonly<Record<AfterHoursSession, SecondRange>> = afterHoursCloseRanges();

function rangeIndexOf(ranges: readonly SecondRange[], time: UnixSeconds): number | null {
  if (!isMarketOpen(time)) return null;
  const second = secondOfDay(time);
  const index = ranges.findIndex((range) => second >= range.from && second < range.until);
  return index < 0 ? null : index;
}

export function afterHoursClockSession(time: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): AfterHoursSession | null {
  const second = secondOfDay(time);
  const { pre, post } = afterHoursCloseRanges(hours);
  if (second >= pre.from && second < pre.until) return "pre";
  if (second >= post.from && second < post.until) return "post";
  return null;
}

export const afterHoursSessionAt = (time: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): AfterHoursSession | null =>
  isMarketOpen(time) ? afterHoursClockSession(time, hours) : null;

export const CLOSING_BOOK_NOTE = "15:30 마감 호가";

export const regularCloseOf = (time: UnixSeconds): UnixSeconds => kstDayStart(time) + REGULAR_CLOSE_SECOND;

export const isAfterRegularClose = (now: UnixSeconds): boolean => secondOfDay(now) >= REGULAR_CLOSE_SECOND;

export const isWithinClosingBook = (depthAt: UnixSeconds): boolean => secondOfDay(depthAt) < CLOSE_MINUTE_END_SECOND;

export function closingBookNote(depthAt: UnixSeconds | undefined, now: UnixSeconds, nxtEnabled: boolean): string | null {
  if (depthAt === undefined || nxtEnabled || kstDay(depthAt) !== kstDay(now) || !isAfterRegularClose(now)) return null;
  return isWithinClosingBook(depthAt) ? CLOSING_BOOK_NOTE : null;
}

export function isRegularSession(time: UnixSeconds): boolean {
  return rangeIndexOf(REGULAR_SESSION, time) !== null;
}

export function isNxtAfterAuction(time: UnixSeconds, venue: Venue = "combined", nxtEnabled = false, krxClosed = false): boolean {
  return isNxtAfterAuctionWindow(time, venue, nxtEnabled, krxClosed);
}

export function visibleExpected(
  frameTime: UnixSeconds | null,
  now: UnixSeconds,
  expected: ExpectedFill | null,
  vi?: (Pick<ViState, "active" | "triggeredAt"> & { readonly market?: ViState["market"] }) | null,
  venue: Venue = "combined",
  nxtEnabled = false,
  krxClosedAt: UnixSeconds | null = null,
): ExpectedFill | null {
  if (frameTime === null || expected === null || !(expected.price > 0) || kstDay(frameTime) !== kstDay(now)) return null;
  const nowClosed = isKrxCloseFilledOnDay(krxClosedAt, now);
  const frameClosed = nowClosed && krxClosedAt !== null && frameTime >= krxClosedAt;
  if (
    vi?.active &&
    (vi.triggeredAt === null || frameTime >= vi.triggeredAt) &&
    !(venue === "combined" && vi.market === "nxt" && isKrxCombinedCallAuction(frameTime, frameClosed))
  ) {
    return expected;
  }
  const frameAuction = activeCallAuction(frameTime, venue, nxtEnabled, frameClosed);
  if (frameAuction === null) return null;
  const nowAuction = activeCallAuction(now, venue, nxtEnabled, nowClosed);
  return nowAuction !== null && frameAuction.kind === nowAuction.kind ? expected : null;
}

export const tradesAlongsideNxt = (venue: Venue, nxtEnabled: boolean | null): boolean => venue === "nxt" || (venue === "combined" && nxtEnabled === true);

export function visibleAfterHours(
  totals: AfterHoursTotals | null,
  now: UnixSeconds,
  venue: Venue,
  nxtEnabled: boolean,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): AfterHoursTotals | null {
  if (totals === null || tradesAlongsideNxt(venue, nxtEnabled) || kstDay(totals.t) !== kstDay(now)) return null;
  const session = afterHoursSessionAt(totals.t, hours);
  return session !== null && session === afterHoursSessionAt(now, hours) ? totals : null;
}
