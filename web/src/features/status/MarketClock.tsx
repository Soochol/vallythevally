import { useMarketDayState } from "../../stores/marketClosed";
import { useServerTime } from "./useServerTime";

export function MarketClock() {
  const now = useServerTime("minute");
  const { sessionLabel } = useMarketDayState(now);
  return <span aria-label="장 상태" title="서버 기준 한국 시각의 장 상태 · 평일 08:00~20:00 및 휴장 달력 반영" className="flex-none text-text-3">
    {sessionLabel}
  </span>;
}
