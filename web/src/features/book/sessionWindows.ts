import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { kstDay, kstDayStart } from "../../lib/kst";
import { CLOSE_MINUTE_END_SECOND, REGULAR_CLOSE_SECOND } from "../../lib/marketSession";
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

export const AFTER_HOURS_CLOSES: Readonly<Record<AfterHoursSession, SecondRange>> = {
  pre: { from: clockSec(8, 30), until: clockSec(8, 41) },
  post: { from: clockSec(15, 30), until: clockSec(16, 1) },
};

function rangeIndexOf(ranges: readonly SecondRange[], time: UnixSeconds): number | null {
  if (!isMarketOpen(time)) return null;
  const second = secondOfDay(time);
  const index = ranges.findIndex((range) => second >= range.from && second < range.until);
  return index < 0 ? null : index;
}

export function afterHoursClockSession(time: UnixSeconds): AfterHoursSession | null {
  const second = secondOfDay(time);
  if (second >= AFTER_HOURS_CLOSES.pre.from && second < AFTER_HOURS_CLOSES.pre.until) return "pre";
  if (second >= AFTER_HOURS_CLOSES.post.from && second < AFTER_HOURS_CLOSES.post.until) return "post";
  return null;
}

export const afterHoursSessionAt = (time: UnixSeconds): AfterHoursSession | null => (isMarketOpen(time) ? afterHoursClockSession(time) : null);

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

export function visibleAfterHours(totals: AfterHoursTotals | null, now: UnixSeconds, venue: Venue, nxtEnabled: boolean): AfterHoursTotals | null {
  if (totals === null || tradesAlongsideNxt(venue, nxtEnabled) || kstDay(totals.t) !== kstDay(now)) return null;
  const session = afterHoursSessionAt(totals.t);
  return session !== null && session === afterHoursSessionAt(now) ? totals : null;
}
