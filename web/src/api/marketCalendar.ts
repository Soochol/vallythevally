import { useQuery } from "@tanstack/react-query";
import type { MarketCalendarSnapshot } from "./generated/MarketCalendarSnapshot";
import { getJson } from "./http";
import { NETWORK_READ_RETRY } from "./retry";

export const MARKET_CALENDAR_QUERY_KEY = ["market-overview", "calendar"] as const;

export function useMarketCalendar() {
  return useQuery({
    queryKey: MARKET_CALENDAR_QUERY_KEY,
    queryFn: ({ signal }) => getJson<MarketCalendarSnapshot>("/api/market-overview/calendar", signal),
    refetchInterval: 10 * 60_000,
    staleTime: 5 * 60_000,
    ...NETWORK_READ_RETRY,
  });
}
