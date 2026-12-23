import { useCallback, useMemo } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { useSymbolInfo, useSymbolInfos } from "../../api/queries";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { isKrxOnly, isTodayPrice, isTradingSession, regularOpenAt } from "../../lib/krxOpening";
import { type TradingHours, tradingHoursForTime } from "../../lib/marketSession";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { quoteBook } from "../../stores/realtime";

export interface OpeningQuote {
  readonly priced: Quote | undefined;
  readonly awaitsPrice: boolean;
  readonly awaitsTrade: boolean;
}

interface OpeningClock {
  readonly now: UnixSeconds;
  readonly hours: TradingHours;
  readonly trading: boolean;
}

function useOpeningClock(enabled: boolean): OpeningClock {
  const now = useMarketSessionSeconds(enabled, false);
  const closedToday = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  return useMemo(() => {
    const hours = tradingHoursForTime(now, tradingHours);
    return { now, hours, trading: isTradingSession(now, closedToday, hours) };
  }, [now, closedToday, tradingHours]);
}

function openingQuoteOf(quote: Quote | undefined, receivedAt: UnixSeconds | null, krxOnly: boolean, { now, hours, trading }: OpeningClock): OpeningQuote {
  if (!krxOnly || !trading) return { priced: quote, awaitsPrice: false, awaitsTrade: false };
  const beforeOpen = now < regularOpenAt(now, hours);
  const awaitsPrice = quote === undefined ? beforeOpen : !isTodayPrice(quote, receivedAt, now, hours);
  return {
    priced: awaitsPrice ? undefined : quote,
    awaitsPrice,
    awaitsTrade: beforeOpen || awaitsPrice || quote?.tradedMillionWon === 0,
  };
}

export function useOpeningQuote(code: SymbolCode, quote: Quote | undefined): OpeningQuote {
  const krxOnly = isKrxOnly(code, useSymbolInfo(code).data);
  return openingQuoteOf(quote, quoteBook.priceReceivedAt(code), krxOnly, useOpeningClock(krxOnly));
}

export type OpeningPriceGate = (code: SymbolCode, quote: Quote | undefined, receivedAt: UnixSeconds | null) => Quote | undefined;

export function useOpeningPriceGate(infos: readonly SymbolInfo[]): OpeningPriceGate {
  const krxOnlyCodes = useMemo(() => new Set(infos.filter((info) => isKrxOnly(info.code, info)).map((info) => info.code)), [infos]);
  const clock = useOpeningClock(krxOnlyCodes.size > 0);
  return useCallback((code, quote, receivedAt) => openingQuoteOf(quote, receivedAt, krxOnlyCodes.has(code), clock).priced, [krxOnlyCodes, clock]);
}

export function useBookOpeningQuotes(codes: readonly SymbolCode[]): (code: SymbolCode) => Quote | undefined {
  const gate = useOpeningPriceGate(useSymbolInfos(codes));
  return useCallback((code) => gate(code, quoteBook.get(code).quote, quoteBook.priceReceivedAt(code)), [gate]);
}
