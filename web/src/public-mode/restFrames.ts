import type { FeedBook } from "../api/generated/FeedBook";
import type { FeedBrokers } from "../api/generated/FeedBrokers";
import type { FeedProgramRow } from "../api/generated/FeedProgramRow";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { OrderBook } from "../api/generated/OrderBook";
import type { ProgramTradePoint } from "../api/generated/ProgramTradePoint";
import type { TradePrint } from "../api/generated/TradePrint";
import type { Venue } from "../api/generated/Venue";
import { parseClockSecond } from "../features/trades/tape";

export interface PrintMark {
  readonly day: number;
  readonly second: number;
  readonly count: number;
}

const WON_PER_MILLION = 1_000_000;

function newestMark(prints: readonly TradePrint[], day: number): PrintMark | null {
  let mark: PrintMark | null = null;
  for (const print of prints) {
    const second = parseClockSecond(print.time);
    if (second === null) continue;
    if (mark === null || second > mark.second) mark = { day, second, count: 1 };
    else if (second === mark.second) mark = { day, second, count: mark.count + 1 };
  }
  return mark;
}

const laterMark = (a: PrintMark | null, b: PrintMark | null): PrintMark | null => {
  if (a === null || b === null) return a ?? b;
  if (a.second !== b.second) return a.second > b.second ? a : b;
  return a.count >= b.count ? a : b;
};

export function freshPrints(prints: readonly TradePrint[], mark: PrintMark | null, day: number, wholeMarkSecond: boolean): { readonly fresh: TradePrint[]; readonly mark: PrintMark | null } {
  const next = laterMark(mark, newestMark(prints, day));
  if (mark === null) return { fresh: [], mark: next };
  const atMark = prints.filter((print) => parseClockSecond(print.time) === mark.second);
  const newAtMark = Math.max(0, atMark.length - mark.count);
  const newer = prints.filter((print) => (parseClockSecond(print.time) ?? -1) > mark.second);
  if (newer.length === 0 && newAtMark === 0) return { fresh: [], mark: next };
  const markRows = wholeMarkSecond && newAtMark > 0 ? atMark : atMark.slice(0, newAtMark);
  return { fresh: [...newer, ...markRows], mark: next };
}

export function tradesOf(newestFirst: readonly TradePrint[], dayStart: number, venue: Venue): FeedTrade[] {
  const fallback = venue === "combined" ? null : venue;
  const trades: FeedTrade[] = [];
  for (const print of newestFirst) {
    const second = parseClockSecond(print.time);
    if (second !== null) trades.push({ t: dayStart + second, price: print.price, qty: print.quantity, venue: print.exchange ?? fallback, strength: null });
  }
  return trades.reverse().sort((a, b) => a.t - b.t);
}

export function bookOf(book: OrderBook, dayStart: number, nowSeconds: number): FeedBook {
  const second = book.bookTime === null ? null : parseClockSecond(book.bookTime);
  return {
    t: second === null ? nowSeconds : dayStart + second,
    asks: book.asks.map((level) => ({ price: level.price, qty: level.quantity })),
    bids: book.bids.map((level) => ({ price: level.price, qty: level.quantity })),
    totalAskQty: book.totalAskQuantity,
    totalBidQty: book.totalBidQuantity,
    expected: book.expected,
  };
}

export interface ProgramMark {
  readonly day: number;
  readonly second: number;
  readonly point: ProgramTradePoint;
}

export function programRowsAfter(points: readonly ProgramTradePoint[], mark: ProgramMark | null, day: number): { readonly rows: FeedProgramRow[]; readonly mark: ProgramMark | null } {
  const timed = points
    .map((point) => ({ point, second: parseClockSecond(point.time) }))
    .filter((entry): entry is { point: ProgramTradePoint; second: number } => entry.second !== null)
    .sort((a, b) => a.second - b.second);
  const last = timed.at(-1);
  if (last === undefined) return { rows: [], mark };
  const next: ProgramMark = { day, second: last.second, point: last.point };
  if (mark === null) return { rows: [], mark: next };
  let previous = mark.point;
  const rows: FeedProgramRow[] = [];
  for (const { point, second } of timed) {
    if (second <= mark.second) continue;
    rows.push({
      t: day + second,
      price: point.price,
      sellQty: point.sellQuantity,
      sellAmount: Math.round(point.sellAmount / WON_PER_MILLION),
      buyQty: point.buyQuantity,
      buyAmount: Math.round(point.buyAmount / WON_PER_MILLION),
      netQty: point.netQuantity,
      netQtyChange: point.netQuantity - previous.netQuantity,
      netAmount: Math.round(point.netAmount / WON_PER_MILLION),
      netAmountChange: Math.round((point.netAmount - previous.netAmount) / WON_PER_MILLION),
    });
    previous = point;
  }
  return { rows, mark: next.second >= mark.second ? next : mark };
}

export const brokersAfter = (snapshots: readonly FeedBrokers[], lastT: number | null): FeedBrokers | null => {
  const latest = snapshots.reduce<FeedBrokers | null>((best, snapshot) => (best === null || snapshot.t > best.t ? snapshot : best), null);
  return latest !== null && (lastT === null || latest.t > lastT) ? latest : null;
};
