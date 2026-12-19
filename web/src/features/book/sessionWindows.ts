import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { kstDay, kstDayStart } from "../../lib/kst";
import {
  afterHoursWindows,
  DEFAULT_TRADING_HOURS,
  formatClockMinute,
  isWeekendKst,
  sessionSchedule,
  type TradingHours,
} from "../../lib/marketSession";
import { isMarketOpen } from "../../lib/time";
import { activeCallAuction, isKrxCloseFilledOnDay, isKrxCombinedCallAuction, isNxtAfterAuctionWindow } from "../../stores/expectedHistory";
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
  isWeekendKst(time) ? null : afterHoursClockSession(time, hours);

export const CLOSING_BOOK_NOTE = "15:30 마감 호가";

export const regularCloseOf = (time: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): UnixSeconds =>
  kstDayStart(time) + sessionSchedule(hours).regularClose;

export const isAfterRegularClose = (now: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean =>
  secondOfDay(now) >= sessionSchedule(hours).regularClose;

export const isWithinClosingBook = (depthAt: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean =>
  secondOfDay(depthAt) < sessionSchedule(hours).closeMinuteEnd;

export function closingBookNote(
  depthAt: UnixSeconds | undefined,
  now: UnixSeconds,
  nxtEnabled: boolean,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): string | null {
  if (depthAt === undefined || nxtEnabled || kstDay(depthAt) !== kstDay(now) || !isAfterRegularClose(now, hours)) return null;
  return isWithinClosingBook(depthAt, hours) ? `${formatClockMinute(hours.closeMinute)} 마감 호가` : null;
}

export function isRegularSession(time: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean {
  const schedule = sessionSchedule(hours);
  return rangeIndexOf([{ from: schedule.regularOpen, until: schedule.closingAuctionStart }], time) !== null;
}

export function isNxtAfterAuction(
  time: UnixSeconds,
  venue: Venue = "combined",
  nxtEnabled = false,
  krxClosed = false,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  return isNxtAfterAuctionWindow(time, venue, nxtEnabled, krxClosed, hours);
}

export function visibleExpected(
  frameTime: UnixSeconds | null,
  now: UnixSeconds,
  expected: ExpectedFill | null,
  vi?: (Pick<ViState, "active" | "triggeredAt"> & { readonly market?: ViState["market"] }) | null,
  venue: Venue = "combined",
  nxtEnabled = false,
  krxClosedAt: UnixSeconds | null = null,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): ExpectedFill | null {
  if (frameTime === null || expected === null || !(expected.price > 0) || kstDay(frameTime) !== kstDay(now)) return null;
  const nowClosed = isKrxCloseFilledOnDay(krxClosedAt, now, hours);
  const frameClosed = nowClosed && krxClosedAt !== null && frameTime >= krxClosedAt;
  if (
    vi?.active &&
    (vi.triggeredAt === null || frameTime >= vi.triggeredAt) &&
    !(venue === "combined" && vi.market === "nxt" && isKrxCombinedCallAuction(frameTime, frameClosed, hours))
  ) {
    return expected;
  }
  const frameAuction = activeCallAuction(frameTime, venue, nxtEnabled, frameClosed, hours);
  if (frameAuction === null) return null;
  const nowAuction = activeCallAuction(now, venue, nxtEnabled, nowClosed, hours);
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
