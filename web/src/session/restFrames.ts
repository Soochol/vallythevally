import type { FeedAfterHoursTotals } from "../api/generated/FeedAfterHoursTotals";
import type { FeedBook } from "../api/generated/FeedBook";
import type { FeedBrokers } from "../api/generated/FeedBrokers";
import type { FeedProgramRow } from "../api/generated/FeedProgramRow";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { OrderBook } from "../api/generated/OrderBook";
import type { ProgramTradePoint } from "../api/generated/ProgramTradePoint";
import type { TradePrint } from "../api/generated/TradePrint";
import type { Venue } from "../api/generated/Venue";
import { parseClockSecond } from "../feed/tradeTape";

interface PrintMark {
  readonly second: number;
  readonly count: number;
}

export interface TradeCursor {
  readonly day: number;
  readonly mark: PrintMark | null;
  readonly delivered: boolean;
}

const WON_PER_MILLION = 1_000_000;

function newestMark(prints: readonly TradePrint[]): PrintMark | null {
  let mark: PrintMark | null = null;
  for (const print of prints) {
    const second = parseClockSecond(print.time);
    if (second === null) continue;
    if (mark === null || second > mark.second) mark = { second, count: 1 };
    else if (second === mark.second) mark = { second, count: mark.count + 1 };
  }
  return mark;
}

function laterMark(a: PrintMark | null, b: PrintMark | null): PrintMark | null {
  if (a === null || b === null) return a ?? b;
  if (a.second !== b.second) return a.second > b.second ? a : b;
  return a.count >= b.count ? a : b;
}

export function nextTrades(prints: readonly TradePrint[], cursor: TradeCursor | null, day: number): { readonly fresh: TradePrint[]; readonly cursor: TradeCursor } {
  if (cursor === null || cursor.day !== day) return { fresh: [], cursor: { day, mark: newestMark(prints), delivered: false } };
  const { mark } = cursor;
  let fresh: TradePrint[];
  if (mark === null) {
    fresh = prints.filter((print) => parseClockSecond(print.time) !== null);
  } else {
    const newer = prints.filter((print) => (parseClockSecond(print.time) ?? -1) > mark.second);
    const atMark = prints.filter((print) => parseClockSecond(print.time) === mark.second);
    fresh = cursor.delivered ? [...newer, ...atMark.slice(0, Math.max(0, atMark.length - mark.count))] : newer;
  }
  return { fresh, cursor: { day, mark: laterMark(mark, newestMark(prints)), delivered: cursor.delivered || fresh.length > 0 } };
}

export function tradesOf(newestFirst: readonly TradePrint[], dayStart: number, venue: Venue): FeedTrade[] {
  const fallback = venue === "combined" ? null : venue;
  const trades: FeedTrade[] = [];
  for (const print of newestFirst) {
    const second = parseClockSecond(print.time);
    if (second !== null) trades.push({ t: dayStart + second, price: print.price, qty: print.quantity, venue: print.exchange ?? fallback, strength: print.strength ?? null, ...(print.unsided ? { unsided: true } : {}) });
  }
  return trades.reverse().sort((a, b) => a.t - b.t);
}

const bookSecond = (book: OrderBook, dayStart: number, nowSeconds: number): number => {
  const second = book.bookTime === null ? null : parseClockSecond(book.bookTime);
  return second === null ? nowSeconds : dayStart + second;
};

export function bookOf(book: OrderBook, dayStart: number, nowSeconds: number): FeedBook {
  return {
    t: bookSecond(book, dayStart, nowSeconds),
    asks: book.asks.map((level) => ({ price: level.price, qty: level.quantity })),
    bids: book.bids.map((level) => ({ price: level.price, qty: level.quantity })),
    totalAskQty: book.totalAskQuantity,
    totalBidQty: book.totalBidQuantity,
    expected: book.expected,
  };
}

export function afterHoursOf(book: OrderBook, dayStart: number, nowSeconds: number): FeedAfterHoursTotals | null {
  if (book.afterHoursAskQuantity === null || book.afterHoursBidQuantity === null) return null;
  return { t: bookSecond(book, dayStart, nowSeconds), askQty: book.afterHoursAskQuantity, bidQty: book.afterHoursBidQuantity };
}

export interface ProgramCursor {
  readonly day: number;
  readonly second: number | null;
  readonly point: ProgramTradePoint | null;
}

const timedPoints = (points: readonly ProgramTradePoint[]) =>
  points
    .map((point) => ({ point, second: parseClockSecond(point.time) }))
    .filter((entry): entry is { point: ProgramTradePoint; second: number } => entry.second !== null)
    .sort((a, b) => a.second - b.second);

const lastOf = (day: number, timed: ReturnType<typeof timedPoints>): ProgramCursor => {
  const last = timed.at(-1);
  return { day, second: last?.second ?? null, point: last?.point ?? null };
};

export function nextProgramRows(points: readonly ProgramTradePoint[], today: boolean, cursor: ProgramCursor | null, day: number): { readonly rows: FeedProgramRow[]; readonly cursor: ProgramCursor } {
  const timed = today ? timedPoints(points) : [];
  if (cursor === null || cursor.day !== day) return { rows: [], cursor: lastOf(day, timed) };
  let previous = cursor.point;
  const rows: FeedProgramRow[] = [];
  for (const { point, second } of timed) {
    if (cursor.second !== null && second <= cursor.second) continue;
    rows.push({
      t: day + second,
      price: point.price,
      sellQty: point.sellQuantity,
      sellAmount: Math.round(point.sellAmount / WON_PER_MILLION),
      buyQty: point.buyQuantity,
      buyAmount: Math.round(point.buyAmount / WON_PER_MILLION),
      netQty: point.netQuantity,
      netQtyChange: point.netQuantity - (previous?.netQuantity ?? 0),
      netAmount: Math.round(point.netAmount / WON_PER_MILLION),
      netAmountChange: Math.round((point.netAmount - (previous?.netAmount ?? 0)) / WON_PER_MILLION),
    });
    previous = point;
  }
  return { rows, cursor: rows.length > 0 ? lastOf(day, timed) : cursor };
}

export const inTimeOrder = (snapshots: readonly FeedBrokers[]): FeedBrokers[] => [...snapshots].sort((a, b) => a.t - b.t);
