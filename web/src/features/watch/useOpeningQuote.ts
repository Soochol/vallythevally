import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { isKrxOnly, isTodayPrice, isTradingSession } from "../../lib/krxOpening";
import { tradingHoursForTime } from "../../lib/marketSession";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { quoteBook } from "../../stores/realtime";

export function useOpeningQuote(code: SymbolCode, quote: Quote | undefined): Quote | undefined {
  const krxOnly = isKrxOnly(code, useSymbolInfo(code).data);
  const now = useMarketSessionSeconds(krxOnly, false);
  const closedToday = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const hours = tradingHoursForTime(now, tradingHours);
  const withheld = quote !== undefined && krxOnly && isTradingSession(now, closedToday, hours) && !isTodayPrice(quote, quoteBook.priceReceivedAt(code), now, hours);
  return withheld ? undefined : quote;
}
