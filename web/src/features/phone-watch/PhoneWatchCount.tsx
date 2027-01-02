import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type Ref, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { serverNow, useServerClock } from "../../api/serverClock";
import { usePublicMode } from "../../api/serverMode";
import { fetchQuotes } from "../../api/userData";
import { isIndexCode } from "../../lib/symbol";
import { useVenue } from "../../stores/ui";
import { RateTally, tallyRates } from "../phone-ui/RateTally";
import { useOpeningPriceGate } from "../watch/useOpeningQuote";

const COUNT_REFRESH_MS = 60_000;

export function PhoneWatchCount({ codes, liveActive, boxRef }: { readonly codes: readonly SymbolCode[]; readonly liveActive: boolean; readonly boxRef: Ref<HTMLDivElement> }) {
  const venue = useVenue();
  const publicMode = usePublicMode();
  const stocks = useMemo(() => [...new Set(codes)].filter((code) => !isIndexCode(code)), [codes]);
  const infos = useSymbolInfos(stocks);
  const openingPrice = useOpeningPriceGate(infos);
  const received = useQuery({
    queryKey: ["phone-watch", "count", venue, stocks.join(",")] as const,
    queryFn: async ({ signal }) => {
      const quotes = await fetchQuotes(stocks, venue, signal);
      return { quotes, receivedAt: Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000) };
    },
    enabled: liveActive && stocks.length > 0,
    placeholderData: keepPreviousData,
    staleTime: COUNT_REFRESH_MS,
    refetchInterval: liveActive && !publicMode ? COUNT_REFRESH_MS : false,
  }).data;
  const counts = useMemo(() => {
    if (received === undefined) return null;
    const bySymbol = new Map(received.quotes.map((quote) => [quote.symbol, quote]));
    return tallyRates(stocks.map((code) => openingPrice(code, bySymbol.get(code), received.receivedAt)?.changeRate));
  }, [received, stocks, openingPrice]);

  if (stocks.length === 0) return null;
  return (
    <div ref={boxRef} className="phone-watch-count">
      <RateTally total={stocks.length} counts={counts} />
    </div>
  );
}
