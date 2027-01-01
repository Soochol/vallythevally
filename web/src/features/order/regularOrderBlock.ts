import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatClockMinute, isAfterMarketUnsupported, secondOfKstDay, sessionSchedule, tradingHoursForTime } from "../../lib/marketSession";
import { isTradingNow, type TradingCalendar } from "../../lib/tradingCalendar";

export function regularOrderBlock(now: UnixSeconds, symbol: Pick<SymbolInfo, "kind" | "nxtEnabled"> | undefined, calendar: TradingCalendar): string | null {
  const hours = tradingHoursForTime(now, calendar.tradingHours);
  const closed = isTradingNow(now, calendar) && secondOfKstDay(now) >= sessionSchedule(hours).regularClose;
  return closed && isAfterMarketUnsupported(symbol) ? `ETF·ETN은 ${formatClockMinute(hours.closeMinute)} 뒤 거래되지 않습니다` : null;
}
