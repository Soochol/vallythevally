import type { UnixSeconds } from "./generated/UnixSeconds";
import { priceLimitRefreshesKst } from "./serverClock";
import { kstIsoDate } from "../lib/kst";
import { DEFAULT_TRADING_HOURS, secondOfKstDay, type TradingHours } from "../lib/marketSession";

function latestPassedRefresh(now: UnixSeconds, hours: TradingHours): number {
  const tod = secondOfKstDay(now);
  let latest = 0;
  for (const at of priceLimitRefreshesKst(hours)) {
    if (tod >= at) latest = at;
    else break;
  }
  return latest;
}

export const fundamentalsEpoch = (now: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): string =>
  `${kstIsoDate(now)}/${latestPassedRefresh(now, hours)}`;
