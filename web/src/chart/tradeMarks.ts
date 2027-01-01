import type { Bar } from "../api/generated/Bar";
import type { OrderSide } from "../api/generated/OrderSide";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { isMinutePeriod } from "../lib/symbol";
import { barInterval } from "./crosshairSync";

export interface OwnTrade {
  readonly t: UnixSeconds;
  readonly side: OrderSide;
  readonly quantity: number;
  readonly price: number;
}

export interface TradeMark {
  readonly index: number;
  readonly t: UnixSeconds;
  readonly side: OrderSide;
  readonly quantity: number;
  readonly amount: number;
}

function barIndexAt(bars: readonly Bar[], period: Period, at: UnixSeconds): number {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (barInterval(bars[mid]!.t, period).end > at) high = mid;
    else low = mid + 1;
  }
  const bar = bars[low];
  if (bar === undefined) return -1;
  const inside = isMinutePeriod(period) ? bar.t <= at : barInterval(bar.t, period).end === barInterval(at, period).end;
  return inside ? low : -1;
}

export function placeTradeMarks(bars: readonly Bar[], period: Period, trades: readonly OwnTrade[]): readonly TradeMark[] {
  const marks = new Map<number, TradeMark>();
  for (const trade of trades) {
    const index = barIndexAt(bars, period, trade.t);
    if (index < 0) continue;
    const key = index * 2 + (trade.side === "buy" ? 0 : 1);
    const before = marks.get(key);
    marks.set(key, {
      index,
      t: bars[index]!.t,
      side: trade.side,
      quantity: (before?.quantity ?? 0) + trade.quantity,
      amount: (before?.amount ?? 0) + trade.quantity * trade.price,
    });
  }
  return [...marks.entries()].sort(([a], [b]) => a - b).map(([, mark]) => mark);
}
