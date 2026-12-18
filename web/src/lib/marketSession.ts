import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { isEtfOrEtn } from "./symbol";
import { isMarketOpen } from "./time";
import { DAY_SECONDS, KST_OFFSET_SECONDS } from "./kst";

export type MarketSession = "closed" | "preMarket" | "openingAuction" | "regular" | "closingAuction" | "nxtAfter";

export const SESSION_LABEL: Readonly<Record<MarketSession, string>> = {
  closed: "장 마감",
  preMarket: "장전",
  openingAuction: "장전 동시호가",
  regular: "정규장",
  closingAuction: "장후 동시호가",
  nxtAfter: "NXT 애프터",
};

const clockSec = (hour: number, minute: number): number => hour * 3600 + minute * 60;

export const FIRST_SESSION_SECOND = clockSec(8, 0);
export const OPENING_AUCTION_READY_SECOND = clockSec(8, 49);
export const REGULAR_OPEN_SECOND = clockSec(9, 0);
export const REGULAR_CLOSE_SECOND = clockSec(15, 30);
export const CLOSE_MINUTE_END_SECOND = clockSec(15, 31);
export const CLOSE_MINUTE_BOOK_READY_SECOND = clockSec(15, 32);
export const CLOSING_AUCTION_MAX_END_SECOND = clockSec(15, 33);
export const CLOSE_BAR_WAIT_END_SECOND = clockSec(15, 35);
export const CLOSE_RETRY_END_SECOND = clockSec(16, 0);

const SESSION_STARTS: readonly (readonly [number, MarketSession])[] = [
  [FIRST_SESSION_SECOND, "preMarket"],
  [clockSec(8, 50), "openingAuction"],
  [REGULAR_OPEN_SECOND, "regular"],
  [clockSec(15, 20), "closingAuction"],
  [REGULAR_CLOSE_SECOND, "nxtAfter"],
];

export function isWeekendKst(unixSeconds: UnixSeconds): boolean {
  const day = new Date((unixSeconds + KST_OFFSET_SECONDS) * 1000).getUTCDay();
  return day === 0 || day === 6;
}

export function secondOfKstDay(unixSeconds: UnixSeconds): number {
  return (((Math.floor(unixSeconds) + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
}

export function isTradingHoursKst(unixSeconds: UnixSeconds): boolean {
  const second = secondOfKstDay(unixSeconds);
  return second >= FIRST_SESSION_SECOND && second < clockSec(20, 0);
}

function isMarketOpenForDay(unixSeconds: UnixSeconds, closedToday?: boolean): boolean {
  if (closedToday === true) return false;
  if (closedToday === false) return isTradingHoursKst(unixSeconds);
  return isMarketOpen(unixSeconds);
}

export function marketSession(unixSeconds: UnixSeconds, closedToday?: boolean): MarketSession {
  if (!isMarketOpenForDay(unixSeconds, closedToday)) return "closed";
  const second = secondOfKstDay(unixSeconds);
  let current: MarketSession = "preMarket";
  for (const [start, session] of SESSION_STARTS) {
    if (second >= start) current = session;
  }
  return current;
}

export function sessionLabelOf(session: MarketSession, closedToday: boolean): string {
  if (session === "closed") return closedToday ? "휴장" : SESSION_LABEL.closed;
  return SESSION_LABEL[session];
}

export const POLL_GRACE_SECONDS = 3600;

const POLL_END_SECOND = clockSec(20, 0) + POLL_GRACE_SECONDS;

export function isPollWindowKst(unixSeconds: UnixSeconds, closedToday?: boolean): boolean {
  if (closedToday === true) return false;
  const second = secondOfKstDay(unixSeconds);
  return second >= FIRST_SESSION_SECOND && second < POLL_END_SECOND;
}

export function pollIntervalMs(refreshMs: number, unixSeconds: UnixSeconds, closedToday?: boolean): number {
  if (isPollWindowKst(unixSeconds, closedToday)) return refreshMs;
  const second = secondOfKstDay(unixSeconds);
  const untilOpen = second < FIRST_SESSION_SECOND ? FIRST_SESSION_SECOND - second : DAY_SECONDS - second + FIRST_SESSION_SECOND;
  return untilOpen * 1000;
}

export interface MarketDayState {
  closedToday: boolean;
  openNow: boolean;
  session: MarketSession;
  sessionLabel: string;
}

export function describeMarketDay(nowSec: UnixSeconds, serverClosed?: boolean): MarketDayState {
  const closedToday = serverClosed ?? isWeekendKst(nowSec);
  const session = marketSession(nowSec, closedToday);
  const openNow = session !== "closed";
  const sessionLabel = sessionLabelOf(session, closedToday);
  return { closedToday, openNow, session, sessionLabel };
}

export type FeedScheduleSymbol = Pick<SymbolInfo, "kind" | "nxtEnabled">;

export function isAfterMarketUnsupported(symbol: FeedScheduleSymbol | null | undefined): boolean {
  return symbol != null && isEtfOrEtn(symbol.kind) && !symbol.nxtEnabled;
}

export function isSymbolRegularClosed(
  symbol: FeedScheduleSymbol | null | undefined,
  nowSec: UnixSeconds,
  closedToday?: boolean,
): boolean {
  if (!isAfterMarketUnsupported(symbol)) return false;
  const { session } = describeMarketDay(nowSec, closedToday);
  return session === "closed" || session === "nxtAfter";
}
