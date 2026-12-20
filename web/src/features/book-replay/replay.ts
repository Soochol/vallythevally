import type { BookReplayBook } from "../../api/generated/BookReplayBook";
import type { BookReplayCoverage } from "../../api/generated/BookReplayCoverage";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { BookReplayMeta } from "../../api/generated/BookReplayMeta";
import type { ReplayVenueScope } from "../../api/generated/ReplayVenueScope";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { BarInterval } from "../../chart/crosshairSync";
import { kstDateOf, toChartTime } from "../../lib/time";

export { kstDateOf };
import type { BookView } from "../book/bookModel";
import { HISTORY_EDGE_TITLE, resolveHistoryEdgeNotice, type HistoryEdge } from "../../lib/historyEdge";
import type { DayPrices } from "../market-window/PriceLadder";
import type { TradeRow } from "../../feed/tradeTape";

export interface ReplayGap {
  readonly startMinute: number;
  readonly endMinute: number;
}

export type ReplayView =
  | { readonly kind: "live" }
  | {
      readonly kind: "none";
      readonly reason: string;
      readonly edge?: HistoryEdge;
      readonly at: UnixSeconds | null;
      readonly gap?: ReplayGap;
    }
  | {
      readonly kind: "past";
      readonly at: UnixSeconds;
      readonly book: BookView;
      readonly lastPrice: number | null;
      readonly previousClose: number | null;
      readonly dayPrices: DayPrices;
      readonly venueScope?: ReplayVenueScope;
      readonly trades: readonly TradeRow[];
    };

export const REPLAY_REASON = {
  inProgress: "아직 진행 중인 봉입니다",
  dayNotCollected: HISTORY_EDGE_TITLE.missingDay,
  symbolNotCollected: HISTORY_EDGE_TITLE.noSymbolData,
  afterLastCovered: "아직 수집되지 않은 구간입니다",
  beforeFirstCovered: "이 시각의 수집 호가가 없습니다",
  gap: "수집이 끊긴 시각입니다",
  loading: "수집 호가를 불러오는 중입니다",
  tradesLoading: "체결을 불러오는 중입니다",
  programLoading: "프로그램 매매를 불러오는 중입니다",
  failed: "수집 호가를 불러오지 못했습니다",
} as const;

export function isReplayGap(replay: ReplayView): boolean {
  return replay.kind === "none" && (replay.gap !== undefined || replay.reason === REPLAY_REASON.gap);
}

const MAX_REPLAY_TRADES = 10;
const REGULAR_OPEN_MINUTE = 9 * 60;
const EMPTY_DAY_PRICES: DayPrices = { open: null, high: null, low: null };

interface TradeOhlPrefix {
  readonly open: number | null;
  readonly high: Float64Array;
  readonly low: Float64Array;
}

const tradeOhlCache = new WeakMap<BookReplayDay, TradeOhlPrefix>();

function buildTradeOhlPrefix(trades: readonly [number, number, number, number][]): TradeOhlPrefix {
  const high = new Float64Array(trades.length);
  const low = new Float64Array(trades.length);
  let open: number | null = null;
  let max = 0;
  let min = 0;
  for (let index = 0; index < trades.length; index++) {
    const price = trades[index]![2];
    if (Number.isFinite(price) && price > 0) {
      if (open === null) {
        open = price;
        max = price;
        min = price;
      } else {
        if (price > max) max = price;
        if (price < min) min = price;
      }
    }
    high[index] = max;
    low[index] = min;
  }
  return { open, high, low };
}

function tradeOhlPrefixOf(day: BookReplayDay): TradeOhlPrefix {
  let prefix = tradeOhlCache.get(day);
  if (prefix === undefined) {
    prefix = buildTradeOhlPrefix(day.trades);
    tradeOhlCache.set(day, prefix);
  }
  return prefix;
}

function runningDayPrices(day: BookReplayDay, tradeCount: number, firstStart: number): DayPrices {
  if (tradeCount === 0) return EMPTY_DAY_PRICES;
  const prefix = tradeOhlPrefixOf(day);
  const high = prefix.high[tradeCount - 1]!;
  const low = prefix.low[tradeCount - 1]!;
  if (high === 0 || low === 0) return EMPTY_DAY_PRICES;
  return {
    open: firstStart > REGULAR_OPEN_MINUTE ? null : prefix.open,
    high,
    low,
  };
}

export function replayDate(bar: BarInterval): string {
  return kstDateOf(bar.end - 1);
}

export function kstMinuteOf(t: UnixSeconds): number {
  const date = new Date(toChartTime(t) * 1000);
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

function isCovered(covered: readonly [number, number][], minute: number): boolean {
  let lo = 0;
  let hi = covered.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (covered[mid]![1] < minute) lo = mid + 1;
    else hi = mid;
  }
  const range = covered[lo];
  return range !== undefined && range[0] <= minute && minute <= range[1];
}

export function uncoveredGapAt(covered: readonly [number, number][], minute: number): ReplayGap | null {
  let lo = 0;
  let hi = covered.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (covered[mid]![1] < minute) lo = mid + 1;
    else hi = mid;
  }
  const before = covered[lo - 1];
  const after = covered[lo];
  if (before === undefined || after === undefined || after[0] <= minute) return null;
  return { startMinute: before[1] + 1, endMinute: after[0] - 1 };
}

export interface ReplayGapJump {
  readonly minute: number;
  readonly at: UnixSeconds;
}

export interface ReplayGapJumps {
  readonly before: ReplayGapJump;
  readonly after: ReplayGapJump;
}

export function gapJumps(at: UnixSeconds, gap: ReplayGap): ReplayGapJumps {
  const shownMinute = kstMinuteOf(at);
  const shownMinuteStart = at - (at % 60);
  const jumpTo = (minute: number): ReplayGapJump => ({
    minute,
    at: shownMinuteStart + (minute - shownMinute) * 60 + 59,
  });
  return { before: jumpTo(gap.startMinute - 1), after: jumpTo(gap.endMinute + 1) };
}

export function formatMinuteOfDay(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export function checkpointDayPrices(meta: BookReplayMeta | null | undefined, minute: number): DayPrices | null {
  if (meta === null || meta === undefined) return null;
  let lo = 0;
  let hi = meta.minutes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (meta.minutes[mid]!.minute <= minute) lo = mid + 1;
    else hi = mid;
  }
  const checkpoint = lo > 0 ? meta.minutes[lo - 1]! : null;
  return checkpoint === null ? null : { open: checkpoint.dayOpen, high: checkpoint.dayHigh, low: checkpoint.dayLow };
}

function lastBookAtOrBefore(books: readonly BookReplayBook[], minute: number): BookReplayBook | null {
  let lo = 0;
  let hi = books.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (books[mid]!.minute <= minute) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? books[lo - 1]! : null;
}

function countTradesAtOrBefore(trades: readonly [number, number, number, number][], minute: number): number {
  let lo = 0;
  let hi = trades.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (trades[mid]![0] <= minute) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function recentTradesAt(trades: readonly [number, number, number, number][], count: number): TradeRow[] {
  const start = Math.max(0, count - MAX_REPLAY_TRADES);
  const rows: TradeRow[] = [];
  for (let index = count - 1; index >= start; index--) {
    const [, secondOfDay, price, signedQty] = trades[index]!;
    rows.push({
      kind: "trade",
      key: `r${index}`,
      origin: "history",
      secondOfDay,
      price,
      quantity: Math.abs(signedQty),
      side: signedQty > 0 ? "buy" : signedQty < 0 ? "sell" : "none",
      venue: "combined",
      receivedAt: 0,
    });
  }
  return rows;
}

function toLevels(raw: readonly [number, number][]) {
  return raw.map(([price, quantity]) => ({ price, quantity, change: 0 }));
}

export interface PriceBounds {
  readonly lower: number | null;
  readonly upper: number | null;
}

export interface ReplayReference {
  readonly previousClose: number | null;
  readonly bounds: PriceBounds;
}

const NO_BOUNDS: PriceBounds = { lower: null, upper: null };

const usablePreviousClose = (value: number | null | undefined): number | null =>
  value !== null && value !== undefined && Number.isFinite(value) && value > 0 ? value : null;

export function resolveReplayPreviousClose(
  dayPreviousClose: number | null | undefined,
  isToday: boolean,
  livePreviousClose: number | null,
): number | null {
  return usablePreviousClose(dayPreviousClose) ?? (isToday ? usablePreviousClose(livePreviousClose) : null);
}

export function replayReference(
  at: UnixSeconds,
  now: UnixSeconds,
  live: ReplayReference,
  dayPreviousClose: number | null = null,
): ReplayReference {
  const isToday = kstDateOf(at) === kstDateOf(now);
  return {
    previousClose: resolveReplayPreviousClose(dayPreviousClose, isToday, live.previousClose),
    bounds: isToday ? live.bounds : NO_BOUNDS,
  };
}

export function filterProgramDays(
  days: readonly string[],
  archiveDays: ReadonlySet<string> | readonly string[] | undefined,
): readonly string[] {
  if (archiveDays === undefined) return days;
  const archive = archiveDays instanceof Set ? archiveDays : new Set(archiveDays);
  return archive.size === 0 ? days : days.filter((day) => !archive.has(day));
}

export function programAbsenceOf(
  absence: Exclude<BookReplayCoverage, "collected">,
  days: readonly string[] | undefined,
  programDays: readonly string[] | undefined,
): Exclude<BookReplayCoverage, "collected"> {
  if (absence === "symbol_not_collected") return absence;
  if (days !== undefined && days.length > 0 && programDays !== undefined && programDays.length === 0) {
    return "symbol_not_collected";
  }
  return absence;
}

export function remainingRefreshDelayMs(updatedAtMs: number, nowMs: number, intervalMs: number): number {
  return Math.max(0, intervalMs - Math.max(0, nowMs - updatedAtMs));
}

export function todayRefreshDelayMs(
  day: BookReplayDay,
  bar: BarInterval,
  now: UnixSeconds,
  updatedAtMs: number,
  nowMs: number,
  intervalMs: number,
): number | null {
  if (now < bar.end) return null;
  if (kstDateOf(bar.end - 1) !== kstDateOf(now)) return null;
  const afterLastCovered =
    day.covered.length > 0 && kstMinuteOf(bar.end - 1) > day.covered[day.covered.length - 1]![1];
  const uncollected =
    day.coverage === "day_not_collected" ||
    day.coverage === "symbol_not_collected" ||
    afterLastCovered;
  if (!uncollected) return null;
  return remainingRefreshDelayMs(updatedAtMs, nowMs, intervalMs);
}

export function replayView(
  day: BookReplayDay,
  bar: BarInterval,
  now: UnixSeconds,
  availableDays?: readonly string[],
  today: string = kstDateOf(now),
  meta: BookReplayMeta | null = null,
): ReplayView {
  const at = bar.end - 1;
  if (now < bar.end) return { kind: "none", reason: REPLAY_REASON.inProgress, at };
  if (day.coverage === "day_not_collected" || day.coverage === "symbol_not_collected") {
    return {
      kind: "none",
      at,
      ...resolveHistoryEdgeNotice({
        requestedDate: day.date,
        availableDays,
        absence: day.coverage,
        today,
      }),
    };
  }
  if (day.covered.length === 0) return { kind: "none", reason: REPLAY_REASON.beforeFirstCovered, at };
  const minute = kstMinuteOf(at);
  const firstStart = day.covered[0]![0];
  const lastEnd = day.covered[day.covered.length - 1]![1];
  if (minute > lastEnd) return { kind: "none", reason: REPLAY_REASON.afterLastCovered, at };
  if (minute < firstStart) return { kind: "none", reason: REPLAY_REASON.beforeFirstCovered, at };
  if (!isCovered(day.covered, minute)) {
    const gap = uncoveredGapAt(day.covered, minute);
    return { kind: "none", reason: REPLAY_REASON.gap, at, ...(gap === null ? {} : { gap }) };
  }
  const book = lastBookAtOrBefore(day.books, minute);
  if (book === null) return { kind: "none", reason: REPLAY_REASON.beforeFirstCovered, at };
  const tradeCount = countTradesAtOrBefore(day.trades, minute);
  const trades = recentTradesAt(day.trades, tradeCount);
  return {
    kind: "past",
    at,
    book: {
      t: at,
      asks: toLevels(book.asks),
      bids: toLevels(book.bids),
      totalAsk: book.totalAsk,
      totalBid: book.totalBid,
      expected: null,
    },
    lastPrice: trades[0]?.price ?? null,
    previousClose: usablePreviousClose(day.previousClose),
    dayPrices: checkpointDayPrices(meta, minute) ?? runningDayPrices(day, tradeCount, firstStart),
    venueScope: day.venueScope,
    trades,
  };
}
