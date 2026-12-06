import { marketSession, sessionLabelOf } from "../../lib/marketSession";
import { useMarketClosedOverride, useMarketClosedToday } from "./marketClosed";
import { useServerTime } from "./useServerTime";

export function MarketClock() {
  const now = useServerTime("minute");
  const liveOverride = useMarketClosedOverride();
  const closedToday = useMarketClosedToday(now);
  const session = marketSession(now, closedToday, liveOverride);
  const label = sessionLabelOf(session, now, closedToday, liveOverride);
  return <span aria-label="장 상태" title="서버 기준 한국 시각의 장 상태 · 평일 08:00~20:00 및 휴장 달력 반영" className="flex-none text-text-3">
    {label}
  </span>;
}
