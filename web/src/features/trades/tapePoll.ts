import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { TradePrint } from "../../api/generated/TradePrint";
import { parseClockSecond } from "./tape";

export interface PrintMark {
  readonly second: number;
  readonly count: number;
}

const KST_OFFSET_SECONDS = 9 * 3_600;
const DAY_SECONDS = 86_400;

export function printMark(prints: readonly TradePrint[]): PrintMark | null {
  let mark: PrintMark | null = null;
  for (const print of prints) {
    const second = parseClockSecond(print.time);
    if (second === null) continue;
    if (mark === null || second > mark.second) mark = { second, count: 1 };
    else if (second === mark.second) mark = { second, count: mark.count + 1 };
  }
  return mark;
}

export function laterMark(a: PrintMark | null, b: PrintMark | null): PrintMark | null {
  if (a === null || b === null) return a ?? b;
  if (a.second !== b.second) return a.second > b.second ? a : b;
  return a.count >= b.count ? a : b;
}

export function freshPrints(prints: readonly TradePrint[], mark: PrintMark | null): { readonly fresh: TradePrint[]; readonly mark: PrintMark | null } {
  const next = laterMark(mark, printMark(prints));
  if (mark === null) return { fresh: [...prints], mark: next };
  const atMark = prints.filter((print) => parseClockSecond(print.time) === mark.second).length;
  let sameSecondFresh = Math.max(0, atMark - mark.count);
  const fresh = prints.filter((print) => {
    const second = parseClockSecond(print.time);
    if (second === null || second < mark.second) return false;
    if (second > mark.second) return true;
    if (sameSecondFresh === 0) return false;
    sameSecondFresh--;
    return true;
  });
  return { fresh, mark: next };
}

export const kstDayStart = (nowMs: number): number => Math.floor((nowMs / 1000 + KST_OFFSET_SECONDS) / DAY_SECONDS) * DAY_SECONDS - KST_OFFSET_SECONDS;

export function feedTradesOf(newestFirst: readonly TradePrint[], dayStart: number): FeedTrade[] {
  const trades: FeedTrade[] = [];
  for (const print of newestFirst) {
    const second = parseClockSecond(print.time);
    if (second !== null) trades.push({ t: dayStart + second, price: print.price, qty: print.quantity, venue: print.exchange, strength: null });
  }
  return trades.reverse();
}
