import { marketSession, SESSION_LABEL } from "../../lib/marketSession";
import { useServerTime } from "./useServerTime";

export function MarketClock() {
  const now = useServerTime("minute");
  return <span aria-label="장 상태" title="서버 기준 한국 시각의 장 상태 · 평일 08:00~20:00 (공휴일 제외 여부는 확인하지 않음)" className="flex-none text-text-3">
    {SESSION_LABEL[marketSession(now)]}
  </span>;
}
