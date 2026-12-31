import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { MarketBriefs } from "./generated/MarketBriefs";
import { getJson } from "./http";

const REFRESH_MS = 5 * 60_000;

export function useMarketBriefs(date: string | null) {
  return useQuery({
    queryKey: ["market-briefs", date],
    queryFn: ({ signal }) => getJson<MarketBriefs>(`/api/market-briefs${date === null ? "" : `?date=${encodeURIComponent(date)}`}`, signal),
    placeholderData: keepPreviousData,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
  });
}
