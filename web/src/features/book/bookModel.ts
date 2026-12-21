import type { FeedBook } from "../../api/generated/FeedBook";
import type { FeedBookRange } from "../../api/generated/FeedBookRange";
import type { FeedAfterHoursTotals } from "../../api/generated/FeedAfterHoursTotals";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDay, kstDayStartOf } from "../../lib/kst";
import { isTradingSession, openingAuctionAt, regularOpenAt } from "../../lib/krxOpening";
import { DEFAULT_TRADING_HOURS, secondOfKstDay, sessionSchedule, type TradingHours, tradingHoursForDay, tradingHoursForTime } from "../../lib/marketSession";
import { formatQuantity } from "../market-window/format";
import type { BookLevel } from "../market-window/ladder";
import { previousTradingDay, type TradingCalendar } from "./afterHoursSlot";
import { type ClosingCut, closingDayOf, type ClosingSession, isWithinClosingBook, WEEKDAY_CALENDAR } from "./closingSession";
import type { AfterHoursTotals } from "./sessionWindows";

export interface BookView {
  readonly t: number | null;
  readonly asks: readonly BookLevel[];
  readonly bids: readonly BookLevel[];
  readonly totalAsk: number;
  readonly totalBid: number;
  readonly expected: { readonly price: number; readonly qty: number } | null;
  readonly depthAt?: UnixSeconds;
  readonly pastDepth?: boolean;
  readonly extractedRange?: FeedBookRange;
}

export type BookState =
  | { readonly phase: "empty" }
  | { readonly phase: "snapshot"; readonly view: BookView; readonly liveBaseline?: boolean }
  | { readonly phase: "live"; readonly view: BookView };

export const EMPTY_BOOK: BookState = { phase: "empty" };

interface RawLevel {
  readonly price: number;
  readonly quantity: number;
}

function withChange(previous: readonly BookLevel[] | null, raw: readonly RawLevel[]): BookLevel[] {
  const before = new Map(previous?.map((level) => [level.price, level.quantity]));
  return raw.map(({ price, quantity }) => ({ price, quantity, change: previous === null ? 0 : (before.has(price) ? quantity - before.get(price)! : 0) }));
}

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;

function snapshotTime(bookTime: string | null, fetchedAt: UnixSeconds | null): UnixSeconds | null {
  if (fetchedAt === null) return null;
  if (bookTime === null) return fetchedAt;
  const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(bookTime);
  if (!match) return fetchedAt;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (hours > 23 || minutes > 59 || seconds > 59) return fetchedAt;
  const kstSeconds = fetchedAt + KST_OFFSET_SECONDS;
  const kstMidnight = kstSeconds - (((kstSeconds % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS);
  return kstMidnight + hours * 3600 + minutes * 60 + seconds - KST_OFFSET_SECONDS;
}

const BOOK_CLOCK_SKEW_SECONDS = 60;

function isPastSnapshot(
  bookTime: string | null,
  receivedAt: UnixSeconds | null,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  if (receivedAt === null || receivedAt >= regularOpenAt(receivedAt, hours)) return false;
  const bookAt = snapshotTime(bookTime, receivedAt);
  return bookTime === null || bookAt === null || bookAt > receivedAt + BOOK_CLOCK_SKEW_SECONDS || bookAt < openingAuctionAt(receivedAt, hours);
}

function snapshotDepthTime(bookTime: string | null, receivedAt: UnixSeconds | null, calendar: TradingCalendar): UnixSeconds | null {
  const bookAt = snapshotTime(bookTime, receivedAt);
  if (receivedAt === null || bookAt === null) return bookAt;
  const today = kstDay(receivedAt);
  const closingDay = closingDayOf(receivedAt, calendar);
  if (closingDay < today) {
    const closeSecond = sessionSchedule(tradingHoursForDay(closingDay, calendar.tradingHours)).regularClose;
    return kstDayStartOf(closingDay) + (bookTime === null ? closeSecond : secondOfKstDay(bookAt));
  }
  const carriedOver = receivedAt < regularOpenAt(receivedAt, tradingHoursForDay(today, calendar.tradingHours)) && bookAt > receivedAt + BOOK_CLOCK_SKEW_SECONDS;
  return carriedOver ? kstDayStartOf(previousTradingDay(today, calendar)) + secondOfKstDay(bookAt) : bookAt;
}

function hasLevels(view: BookView): boolean {
  return view.asks.length > 0 || view.bids.length > 0;
}

const hasQuantity = (levels: readonly { readonly quantity: number }[]): boolean => levels.some((level) => level.quantity > 0);

export const hasDepth = (view: Pick<BookView, "asks" | "bids">): boolean => hasQuantity(view.asks) || hasQuantity(view.bids);

const depthStamp = (view: Pick<BookView, "asks" | "bids">, at: UnixSeconds | null): UnixSeconds | undefined => (at !== null && hasDepth(view) ? at : undefined);

export function zeroChangeLevels(levels: readonly BookLevel[]): readonly BookLevel[] {
  return levels.every((level) => level.change === 0) ? levels : withChange(null, levels);
}

function sameExpected(a: BookView["expected"], b: BookView["expected"]): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.price === b.price && a.qty === b.qty;
}

function sameExtractedRange(a: FeedBookRange | undefined, b: FeedBookRange | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.maxAsk === b.maxAsk && a.minBid === b.minBid;
}

const levelsTime = (view: BookView): UnixSeconds | null => view.depthAt ?? view.t;

function isBeforeOpening(view: BookView, now: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean {
  const time = levelsTime(view);
  return view.pastDepth === true || (time !== null && time < openingAuctionAt(now, hours));
}

function isDifferentKstDay(previous: UnixSeconds | null, next: UnixSeconds | null): boolean {
  return previous !== null && next !== null && kstDay(previous) !== kstDay(next);
}

function retainPreviousLevels(previous: BookView, next: BookView, nextAt: UnixSeconds | null): BookView {
  if (hasLevels(next)) return next;
  if (!hasLevels(previous) || isDifferentKstDay(levelsTime(previous), nextAt)) {
    return !hasLevels(previous)
      && previous.t === next.t
      && previous.totalAsk === next.totalAsk
      && previous.totalBid === next.totalBid
      && previous.pastDepth === next.pastDepth
      && sameExpected(previous.expected, next.expected)
      && sameExtractedRange(previous.extractedRange, next.extractedRange)
      ? previous
      : next;
  }
  const asks = zeroChangeLevels(previous.asks);
  const bids = zeroChangeLevels(previous.bids);
  if (asks === previous.asks && bids === previous.bids && previous.t === next.t && sameExpected(previous.expected, next.expected)) {
    return previous;
  }
  return {
    t: next.t,
    asks,
    bids,
    totalAsk: previous.totalAsk,
    totalBid: previous.totalBid,
    expected: next.expected,
    depthAt: previous.depthAt,
    pastDepth: previous.pastDepth,
    ...(previous.extractedRange !== undefined ? { extractedRange: previous.extractedRange } : {}),
  };
}

export function resumeBook(state: BookState): BookState {
  if (state.phase === "empty") return state;
  if (!hasLevels(state.view)) return EMPTY_BOOK;
  const asks = zeroChangeLevels(state.view.asks);
  const bids = zeroChangeLevels(state.view.bids);
  const liveBaseline = state.phase === "live" || state.liveBaseline === true;
  if (state.phase === "snapshot" && asks === state.view.asks && bids === state.view.bids && Boolean(state.liveBaseline) === liveBaseline) {
    return state;
  }
  return {
    phase: "snapshot",
    view: asks === state.view.asks && bids === state.view.bids ? state.view : { ...state.view, asks, bids },
    liveBaseline,
  };
}

export function acceptSnapshot(
  state: BookState,
  book: OrderBook,
  fetchedAt: UnixSeconds | null = null,
  serverReceivedAt: UnixSeconds | null = fetchedAt,
  calendar: TradingCalendar = WEEKDAY_CALENDAR,
): BookState {
  if (state.phase === "live") return state;
  const expected = book.expected && book.expected.price > 0 ? { price: book.expected.price, qty: book.expected.qty } : null;
  const asks = withChange(null, book.asks);
  const bids = withChange(null, book.bids);
  const snapshotAt = snapshotDepthTime(book.bookTime, serverReceivedAt, calendar);
  const pastDepth =
    serverReceivedAt !== null &&
    closingDayOf(serverReceivedAt, calendar) === kstDay(serverReceivedAt) &&
    isPastSnapshot(book.bookTime, serverReceivedAt, tradingHoursForTime(serverReceivedAt, calendar.tradingHours));
  const next: BookView = {
    asks,
    bids,
    totalAsk: book.totalAskQuantity,
    totalBid: book.totalBidQuantity,
    expected,
    t: expected !== null ? snapshotTime(book.bookTime, fetchedAt) : null,
    depthAt: depthStamp({ asks, bids }, snapshotAt),
    ...(pastDepth ? { pastDepth: true } : {}),
  };
  if (state.phase === "snapshot") {
    const view = retainPreviousLevels(state.view, next, snapshotAt);
    if (view === state.view) return state;
    const liveBaseline = !hasLevels(next) && hasLevels(view) && state.liveBaseline === true;
    return { phase: "snapshot", view, liveBaseline };
  }
  return { phase: "snapshot", view: next, liveBaseline: false };
}

function keepingBlankedDepths(previous: readonly RawLevel[] | null, frame: FeedBook["asks"], direction: 1 | -1): RawLevel[] {
  const deepest = frame.findLastIndex((level) => level !== null);
  const kept: RawLevel[] = [];
  frame.slice(0, deepest + 1).forEach((level, depth) => {
    const before = kept.at(-1)?.price;
    const after = frame.slice(depth + 1).find((next) => next !== null)?.price;
    const candidate = level === null ? previous?.[depth] : { price: level.price, quantity: level.qty };
    const fitsBetween = (price: number) => before !== undefined && (price - before) * direction > 0 && (after === undefined || (after - price) * direction > 0);
    if (candidate && (level !== null || fitsBetween(candidate.price))) kept.push(candidate);
  });
  return kept;
}

export function acceptLive(state: BookState, book: FeedBook): BookState {
  const baseline = state.phase === "live" || (state.phase === "snapshot" && state.liveBaseline === true) ? state.view : null;
  const previousLive = baseline !== null && baseline.pastDepth !== true && !isDifferentKstDay(levelsTime(baseline), book.t) ? baseline : null;
  const asks = withChange(previousLive?.asks ?? null, keepingBlankedDepths(previousLive?.asks ?? null, book.asks, 1));
  const bids = withChange(previousLive?.bids ?? null, keepingBlankedDepths(previousLive?.bids ?? null, book.bids, -1));
  const next: BookView = {
    t: book.t,
    asks,
    bids,
    totalAsk: book.totalAskQty,
    totalBid: book.totalBidQty,
    expected: book.expected,
    depthAt: depthStamp({ asks, bids }, book.t),
    ...(book.extractedRange !== undefined ? { extractedRange: book.extractedRange } : {}),
  };
  if (!hasLevels(next)) {
    if (state.phase === "empty") return { phase: "snapshot", view: next, liveBaseline: false };
    const view = retainPreviousLevels(state.view, next, book.t);
    if (state.phase === "live" && hasLevels(view)) return view === state.view ? state : { phase: "live", view };
    const liveBaseline = hasDepth(view);
    return view === state.view && state.phase === "snapshot" && Boolean(state.liveBaseline) === liveBaseline
      ? state
      : { phase: "snapshot", view, liveBaseline };
  }
  return { phase: "live", view: next };
}

const BEST_FIRST: Record<"ask" | "bid", (a: number, b: number) => number> = { ask: (a, b) => a - b, bid: (a, b) => b - a };

const hasPointQuantity = ([price, quantity]: readonly [number, number]): boolean => price > 0 && quantity > 0;

function depthLevels(side: "ask" | "bid", raw: readonly (readonly [number, number])[]): BookLevel[] {
  return raw
    .filter(hasPointQuantity)
    .map(([price, quantity]) => ({ price, quantity, change: 0 }))
    .sort((a, b) => BEST_FIRST[side](a.price, b.price));
}

export function lastDepthUntil(points: readonly QuoteDepthPoint[], until: UnixSeconds): QuoteDepthPoint | null {
  let last: QuoteDepthPoint | null = null;
  for (const point of points) {
    const withDepth = point.asks.some(hasPointQuantity) || point.bids.some(hasPointQuantity);
    if (withDepth && point.t <= until && (last === null || point.t > last.t)) last = point;
  }
  return last;
}

const viewOf = (book: BookState): BookView | null => (book.phase === "empty" ? null : book.view);

export type KeptDepths = Readonly<Record<ClosingCut, BookView | null>>;

export function keepClosingDepth(
  kept: BookView | null,
  book: BookState,
  cut: ClosingCut,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): BookView | null {
  const view = viewOf(book);
  if (view?.depthAt === undefined || !isWithinClosingBook(view.depthAt, cut, hours) || (cut === "regular" && view.pastDepth === true)) return kept;
  return kept?.depthAt !== undefined && kept.depthAt > view.depthAt ? kept : view;
}

export function keepClosingDepths(kept: KeptDepths, book: BookState, hours: TradingHours = DEFAULT_TRADING_HOURS): KeptDepths {
  const regular = keepClosingDepth(kept.regular, book, "regular", hours);
  const nxt = keepClosingDepth(kept.nxt, book, "nxt", hours);
  return regular === kept.regular && nxt === kept.nxt ? kept : { regular, nxt };
}

const isPastDepth = (view: BookView, session: ClosingSession): boolean => {
  if (!session.ongoing) return view.depthAt !== undefined && kstDay(view.depthAt) < session.day;
  const time = levelsTime(view);
  return (session.waitsForAuction && view.pastDepth === true) || (time !== null && time < session.openingAt);
};

function latestDepthOf(session: ClosingSession, book: BookState, kept: BookView | null): BookView | null {
  let latest: BookView | null = null;
  for (const view of [viewOf(book), kept]) {
    if (view?.depthAt === undefined || isPastDepth(view, session)) continue;
    if (latest?.depthAt === undefined || view.depthAt > latest.depthAt) latest = view;
  }
  return latest;
}

export function needsClosingDepth(book: BookState, kept: BookView | null, now: UnixSeconds, session: ClosingSession): boolean {
  return now >= session.closeAt && (latestDepthOf(session, book, kept)?.depthAt ?? 0) < session.completeFrom;
}

function withoutPastDepth(book: BookState, session: ClosingSession): BookState {
  if (book.phase === "empty" || !isPastDepth(book.view, session)) return book;
  const { extractedRange: _dropped, ...rest } = book.view;
  return { ...book, view: { ...rest, asks: [], bids: [], totalAsk: 0, totalBid: 0, depthAt: undefined } };
}

function servedDepth(point: QuoteDepthPoint): BookView {
  const asks = depthLevels("ask", point.asks);
  const bids = depthLevels("bid", point.bids);
  return {
    t: null,
    asks,
    bids,
    totalAsk: asks.reduce((sum, level) => sum + level.quantity, 0),
    totalBid: bids.reduce((sum, level) => sum + level.quantity, 0),
    expected: null,
    depthAt: point.t,
  };
}

const minuteOf = (time: UnixSeconds): number => Math.floor(time / 60);

export function closingBook(
  book: BookState,
  kept: BookView | null,
  served: QuoteDepthPoint | null,
  now: UnixSeconds,
  session: ClosingSession,
): BookState {
  const current = withoutPastDepth(book, session);
  if (now < session.closeAt) return current;
  const held = latestDepthOf(session, current, kept);
  const depth = served !== null && minuteOf(served.t) > minuteOf(held?.depthAt ?? 0) ? servedDepth(served) : held;
  const view = viewOf(current);
  if (depth === null || depth === view) return current;
  return {
    phase: "snapshot",
    view: { ...depth, asks: zeroChangeLevels(depth.asks), bids: zeroChangeLevels(depth.bids), t: view?.t ?? null, expected: view?.expected ?? null },
  };
}

export function awaitsOpeningDepth(
  received: BookState,
  shown: BookState,
  now: UnixSeconds,
  closedToday?: boolean,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  if (received.phase === "empty" || shown.phase === "empty" || hasLevels(shown.view) || !isTradingSession(now, closedToday, hours)) return false;
  return now < regularOpenAt(now, hours) || isBeforeOpening(received.view, now, hours);
}

export type AfterHoursState =
  | { readonly source: "snapshot"; readonly totals: AfterHoursTotals }
  | { readonly source: "live"; readonly totals: AfterHoursTotals };

export function resumeAfterHours(state: AfterHoursState | null): AfterHoursState | null {
  if (state === null || state.source === "snapshot") return state;
  return { source: "snapshot", totals: state.totals };
}

export function acceptAfterHoursSnapshot(state: AfterHoursState | null, book: OrderBook, fetchedAt: UnixSeconds): AfterHoursState | null {
  if (state?.source === "live") return state;
  if (book.afterHoursAskQuantity === null && book.afterHoursBidQuantity === null) return null;
  return { source: "snapshot", totals: { t: fetchedAt, askQty: book.afterHoursAskQuantity ?? 0, bidQty: book.afterHoursBidQuantity ?? 0 } };
}

export function acceptAfterHoursLive(totals: FeedAfterHoursTotals): AfterHoursState {
  return { source: "live", totals };
}

export interface RegularTotals {
  readonly ask: number | null;
  readonly bid: number | null;
}

export interface StripTotals {
  readonly ask: number | null;
  readonly bid: number | null;
  readonly source: "regular" | "afterHours";
  readonly description: string | null;
}

export const regularStrip = ({ ask, bid }: RegularTotals): StripTotals => ({ ask, bid, source: "regular", description: null });

export function stripTotals(regular: RegularTotals | null, afterHours: AfterHoursTotals | null): StripTotals {
  if (afterHours === null) return regularStrip(regular ?? { ask: null, bid: null });
  const regularNote = regular?.ask == null || regular.bid === null ? "" : ` · 정규 총잔량 매도 ${formatQuantity(regular.ask)} · 매수 ${formatQuantity(regular.bid)}`;
  return { ask: afterHours.askQty, bid: afterHours.bidQty, source: "afterHours", description: `시간외 종가 잔량${regularNote}` };
}
