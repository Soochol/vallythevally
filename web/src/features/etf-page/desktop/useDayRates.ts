import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { serverNow, useServerClock } from "../../../api/serverClock";
import { fetchQuotes } from "../../../api/userData";
import { kstIsoDate } from "../../../lib/kst";
import { isStockCode } from "../../../lib/symbol";
import { useVenue } from "../../../stores/ui";
import { dayText } from "./etfText";

const REFRESH_MS = 60_000;

export interface DayRates {
  readonly rates: ReadonlyMap<string, number>;
  readonly day: string | null;
  readonly dayName: string;
  readonly failed: boolean;
}

export function useDayRates(codes: readonly string[]): DayRates {
  const venue = useVenue();
  const serverTimeOrigin = useServerClock((clock) => clock.serverTimeOrigin);
  const wanted = useMemo(() => [...new Set(codes.filter(isStockCode))].sort(), [codes]);
  const quotes = useQuery({
    queryKey: ["etf", "day-rates", venue, wanted.join(",")],
    queryFn: ({ signal }) => fetchQuotes(wanted, venue, signal),
    enabled: wanted.length > 0,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
  });
  return useMemo(() => {
    const found = quotes.data ?? [];
    const latest = Math.max(0, ...found.map((quote) => quote.t));
    const day = latest === 0 ? null : kstIsoDate(latest);
    return {
      rates: new Map(found.map((quote) => [quote.symbol, quote.changeRate])),
      day,
      dayName: day === null || day === kstIsoDate(serverNow(serverTimeOrigin) / 1000) ? "오늘" : dayText(day),
      failed: quotes.isError && quotes.data === undefined,
    };
  }, [quotes.data, quotes.isError, serverTimeOrigin]);
}
