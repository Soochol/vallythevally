import { useCallback, useSyncExternalStore } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { type ExpectedOpening, expectedOpeningQuote, isKrxOnly, isOpeningAuction, isTodayPrice, isTradingSession } from "../../lib/krxOpening";
import { tradingHoursForTime } from "../../lib/marketSession";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { openingExpected, quoteBook } from "../../stores/realtime";

const NOT_LISTENING = () => () => {};

function useOpeningExpected(code: SymbolCode, listening: boolean): ExpectedOpening | null {
  const subscribe = useCallback((listener: () => void) => openingExpected.subscribe(code, listener), [code]);
  return useSyncExternalStore(listening ? subscribe : NOT_LISTENING, () => openingExpected.get(code));
}

export function useOpeningQuote(code: SymbolCode, quote: Quote | undefined): Quote | undefined {
  const krxOnly = isKrxOnly(code, useSymbolInfo(code).data);
  const now = useMarketSessionSeconds(krxOnly, false);
  const closedToday = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const hours = tradingHoursForTime(now, tradingHours);
  const withheld = quote !== undefined && krxOnly && isTradingSession(now, closedToday, hours) && !isTodayPrice(quote, quoteBook.priceReceivedAt(code), now, hours);
  const expected = useOpeningExpected(code, withheld && isOpeningAuction(now, hours));
  if (!withheld) return quote;
  const opening = expected === null ? null : expectedOpeningQuote(quote, expected);
  return opening !== null && isTodayPrice(opening, null, now, hours) ? opening : undefined;
}
