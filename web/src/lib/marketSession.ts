import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { isEtfOrEtn } from "./symbol";
import { addKstDays, DAY_SECONDS, KST_OFFSET_SECONDS, kstDay, kstIsoDate } from "./kst";

export type MarketSession = "closed" | "preMarket" | "openingAuction" | "regular" | "closingAuction" | "nxtAfter";

export const SESSION_LABEL: Readonly<Record<MarketSession, string>> = {
  closed: "장 마감",
  preMarket: "프리마켓",
  openingAuction: "장전 동시호가",
  regular: "정규장",
  closingAuction: "장후 동시호가",
  nxtAfter: "애프터마켓",
};

const clockSec = (hour: number, minute: number): number => hour * 3600 + minute * 60;

export const CLOSING_BOOK_CLEAR_SECOND = clockSec(6, 0);
export const FIRST_SESSION_SECOND = clockSec(8, 0);
export const LAST_SESSION_SECOND = clockSec(20, 0);

export interface TradingHours {
  readonly openMinute: number;
  readonly closeMinute: number;
}

export interface AfterHoursWindows {
  readonly preFrom: number;
  readonly preUntil: number;
  readonly preDisplayUntil: number;
  readonly postFrom: number;
  readonly postFillsFrom: number;
  readonly postUntil: number;
  readonly postDisplayUntil: number;
}

export type TradingHoursByDate = Readonly<Record<string, TradingHours>>;

export const DEFAULT_REGULAR_OPEN_MINUTE = 9 * 60;
export const DEFAULT_REGULAR_CLOSE_MINUTE = 15 * 60 + 30;
export const DEFAULT_TRADING_HOURS: TradingHours = Object.freeze({
  openMinute: DEFAULT_REGULAR_OPEN_MINUTE,
  closeMinute: DEFAULT_REGULAR_CLOSE_MINUTE,
});

export interface SessionSchedule {
  readonly openingAuctionStart: number;
  readonly openingAuctionReady: number;
  readonly combinedOpeningAuctionStart: number;
  readonly regularOpen: number;
  readonly closingAuctionStart: number;
  readonly regularClose: number;
  readonly closeMinuteEnd: number;
  readonly closeMinuteBookReady: number;
  readonly closingAuctionMaxEnd: number;
  readonly closeBarWaitEnd: number;
  readonly nxtAfterAuctionEnd: number;
  readonly closeRetryEnd: number;
}

function buildSessionSchedule(hours: TradingHours): SessionSchedule {
  const regularOpen = hours.openMinute * 60;
  const regularClose = hours.closeMinute * 60;
  return {
    openingAuctionStart: (hours.openMinute - 30) * 60,
    openingAuctionReady: (hours.openMinute - 11) * 60,
    combinedOpeningAuctionStart: (hours.openMinute - 10) * 60,
    regularOpen,
    closingAuctionStart: Math.max(regularOpen, (hours.closeMinute - 10) * 60),
    regularClose,
    closeMinuteEnd: (hours.closeMinute + 1) * 60,
    closeMinuteBookReady: (hours.closeMinute + 2) * 60,
    closingAuctionMaxEnd: (hours.closeMinute + 3) * 60,
    closeBarWaitEnd: (hours.closeMinute + 5) * 60,
    nxtAfterAuctionEnd: (hours.closeMinute + 10) * 60,
    closeRetryEnd: (hours.closeMinute + 30) * 60,
  };
}

const DEFAULT_SESSION_SCHEDULE: SessionSchedule = Object.freeze(buildSessionSchedule(DEFAULT_TRADING_HOURS));

export function sessionSchedule(hours: TradingHours = DEFAULT_TRADING_HOURS): SessionSchedule {
  if (
    hours.openMinute === DEFAULT_TRADING_HOURS.openMinute &&
    hours.closeMinute === DEFAULT_TRADING_HOURS.closeMinute
  ) {
    return DEFAULT_SESSION_SCHEDULE;
  }
  return buildSessionSchedule(hours);
}

export function formatClockMinute(minuteOfDay: number): string {
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function afterHoursWindows(hours: TradingHours = DEFAULT_TRADING_HOURS): AfterHoursWindows {
  return {
    preFrom: (hours.openMinute - 30) * 60,
    preUntil: (hours.openMinute - 20) * 60,
    preDisplayUntil: (hours.openMinute - 19) * 60,
    postFrom: hours.closeMinute * 60,
    postFillsFrom: (hours.closeMinute + 10) * 60,
    postUntil: (hours.closeMinute + 30) * 60,
    postDisplayUntil: (hours.closeMinute + 31) * 60,
  };
}

export function isValidTradingHours(openMinute: number, closeMinute: number): boolean {
  return (
    Number.isInteger(openMinute) &&
    Number.isInteger(closeMinute) &&
    openMinute >= 30 &&
    openMinute < closeMinute &&
    closeMinute <= 24 * 60 - 31
  );
}

const tradingHoursByDayCache = new WeakMap<TradingHoursByDate, ReadonlyMap<number, TradingHours>>();

function parseCompactDateDay(date: string): number | null {
  if (date.length !== 8) return null;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(4, 6));
  const day = Number(date.slice(6, 8));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / (DAY_SECONDS * 1000));
}

function tradingHoursMapOf(byDate: TradingHoursByDate): ReadonlyMap<number, TradingHours> {
  const cached = tradingHoursByDayCache.get(byDate);
  if (cached !== undefined) return cached;
  const byDay = new Map<number, TradingHours>();
  for (const [date, hours] of Object.entries(byDate)) {
    const day = parseCompactDateDay(date);
    if (day !== null && hours !== undefined) byDay.set(day, hours);
  }
  tradingHoursByDayCache.set(byDate, byDay);
  return byDay;
}

export function tradingHoursForDate(date: string, byDate?: TradingHoursByDate): TradingHours {
  if (byDate === undefined || !Object.hasOwn(byDate, date)) return DEFAULT_TRADING_HOURS;
  return byDate[date] ?? DEFAULT_TRADING_HOURS;
}

export function tradingHoursForDay(day: number, byDate?: TradingHoursByDate): TradingHours {
  if (byDate === undefined) return DEFAULT_TRADING_HOURS;
  const byDay = tradingHoursMapOf(byDate);
  return byDay.size === 0 ? DEFAULT_TRADING_HOURS : (byDay.get(day) ?? DEFAULT_TRADING_HOURS);
}

export function tradingHoursForTime(time: UnixSeconds, byDate?: TradingHoursByDate): TradingHours {
  return tradingHoursForDay(kstDay(time), byDate);
}

export function isWeekendKst(unixSeconds: UnixSeconds): boolean {
  const day = new Date((unixSeconds + KST_OFFSET_SECONDS) * 1000).getUTCDay();
  return day === 0 || day === 6;
}

export function secondOfKstDay(unixSeconds: UnixSeconds): number {
  return (((Math.floor(unixSeconds) + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
}

export function isTradingHoursKst(unixSeconds: UnixSeconds): boolean {
  const second = secondOfKstDay(unixSeconds);
  return second >= FIRST_SESSION_SECOND && second < LAST_SESSION_SECOND;
}

function isMarketOpenForDay(unixSeconds: UnixSeconds, closedToday?: boolean): boolean {
  if (closedToday === true) return false;
  if (closedToday === false) return isTradingHoursKst(unixSeconds);
  return !isWeekendKst(unixSeconds) && isTradingHoursKst(unixSeconds);
}

export function marketSession(
  unixSeconds: UnixSeconds,
  closedToday?: boolean,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): MarketSession {
  if (!isMarketOpenForDay(unixSeconds, closedToday)) return "closed";
  const second = secondOfKstDay(unixSeconds);
  const schedule = sessionSchedule(hours);
  if (second >= schedule.regularClose) return "nxtAfter";
  if (second >= schedule.closingAuctionStart) return "closingAuction";
  if (second >= schedule.regularOpen) return "regular";
  if (second >= schedule.combinedOpeningAuctionStart) return "openingAuction";
  return "preMarket";
}

export function sessionLabelOf(session: MarketSession, closedToday: boolean): string {
  if (session === "closed") return closedToday ? "휴장" : SESSION_LABEL.closed;
  return SESSION_LABEL[session];
}

export const POLL_GRACE_SECONDS = 3600;

const POLL_END_SECOND = LAST_SESSION_SECOND + POLL_GRACE_SECONDS;

export function isPollWindowKst(unixSeconds: UnixSeconds, closedToday?: boolean, endSecond: number = POLL_END_SECOND): boolean {
  if (closedToday === true) return false;
  const second = secondOfKstDay(unixSeconds);
  return second >= FIRST_SESSION_SECOND && second < endSecond;
}

export function hasPollWindowRunSince(receivedAt: UnixSeconds, now: UnixSeconds, closedToday: boolean | undefined, endSecond: number): boolean {
  if (kstDay(receivedAt) !== kstDay(now)) return true;
  return closedToday !== true && secondOfKstDay(now) >= FIRST_SESSION_SECOND && secondOfKstDay(receivedAt) < endSecond;
}

export interface NightCalendar {
  readonly closedDays: readonly string[];
  readonly openOverrides: readonly string[];
  readonly marketClosedToday: boolean | null;
}

const FUTURES_NIGHT_POLL_START_SEC = clockSec(18, 0);
const FUTURES_NIGHT_POLL_END_SEC = clockSec(6, 5);

export function isKstIsoDateTradingDay(isoDate: string, nowSec: UnixSeconds, calendar: NightCalendar): boolean {
  const compact = isoDate.replaceAll("-", "");
  if (calendar.openOverrides.includes(compact)) return true;
  if (calendar.closedDays.includes(compact)) return false;
  if (isoDate === kstIsoDate(nowSec) && calendar.marketClosedToday !== null) {
    return !calendar.marketClosedToday;
  }
  const dayOfWeek = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return dayOfWeek !== 0 && dayOfWeek !== 6;
}

const LONGEST_CLOSED_RUN_DAYS = 14;

export function lastSessionDayAt(receivedAt: UnixSeconds, nowSec: UnixSeconds, calendar: NightCalendar): string {
  const receivedDay = kstIsoDate(receivedAt);
  let day = secondOfKstDay(receivedAt) < FIRST_SESSION_SECOND ? addKstDays(receivedDay, -1) : receivedDay;
  for (let left = LONGEST_CLOSED_RUN_DAYS; left > 0 && !isKstIsoDateTradingDay(day, nowSec, calendar); left -= 1) day = addKstDays(day, -1);
  return day;
}

export function isFuturesNightOpenForStartDate(startIsoDate: string, nowSec: UnixSeconds, calendar: NightCalendar): boolean {
  return (
    isKstIsoDateTradingDay(startIsoDate, nowSec, calendar) &&
    isKstIsoDateTradingDay(addKstDays(startIsoDate, 1), nowSec, calendar)
  );
}

export function isFuturesNightPollWindowKst(unixSeconds: UnixSeconds, calendar: NightCalendar): boolean {
  const second = secondOfKstDay(unixSeconds);
  const todayIso = kstIsoDate(unixSeconds);
  if (second >= FUTURES_NIGHT_POLL_START_SEC) {
    return isFuturesNightOpenForStartDate(todayIso, unixSeconds, calendar);
  }
  if (second <= FUTURES_NIGHT_POLL_END_SEC) {
    return isFuturesNightOpenForStartDate(addKstDays(todayIso, -1), unixSeconds, calendar);
  }
  return false;
}

export function pollIntervalMs(refreshMs: number, unixSeconds: UnixSeconds, closedToday?: boolean, endSecond?: number): number {
  if (isPollWindowKst(unixSeconds, closedToday, endSecond)) return refreshMs;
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

export function describeMarketDay(
  nowSec: UnixSeconds,
  serverClosed?: boolean,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): MarketDayState {
  const closedToday = serverClosed ?? isWeekendKst(nowSec);
  const session = marketSession(nowSec, closedToday, hours);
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
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  if (!isAfterMarketUnsupported(symbol)) return false;
  const { session } = describeMarketDay(nowSec, closedToday, hours);
  return session === "closed" || session === "nxtAfter";
}
