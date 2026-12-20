import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { LastTrade } from "../../feed/tradeTape";
import { kstDay } from "../../lib/kst";
import type { DayPrices } from "../market-window/PriceLadder";

export function reachedDayPrices(day: DayPrices, dayAt: UnixSeconds | null, trade: LastTrade | null): DayPrices {
  if (trade === null || dayAt === null || kstDay(trade.t) !== kstDay(dayAt)) return day;
  const high = day.high === null || trade.price <= day.high ? day.high : trade.price;
  const low = day.low === null || trade.price >= day.low ? day.low : trade.price;
  return high === day.high && low === day.low ? day : { ...day, high, low };
}
