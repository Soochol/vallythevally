import { useQuery } from "@tanstack/react-query";
import type { UsIndexFuturesSnapshot } from "./generated/UsIndexFuturesSnapshot";
import { getJson } from "./http";
import { NETWORK_READ_RETRY } from "./retry";

export const US_INDEX_FUTURES_QUERY_KEY = ["market-overview", "us-index-futures"] as const;

export const fetchUsIndexFutures = (signal?: AbortSignal): Promise<UsIndexFuturesSnapshot> =>
  getJson<UsIndexFuturesSnapshot>("/api/market-overview/us-index-futures", signal);

export function useUsIndexFutures() {
  return useQuery({
    queryKey: US_INDEX_FUTURES_QUERY_KEY,
    queryFn: ({ signal }) => fetchUsIndexFutures(signal),
    refetchInterval: 30_000,
    staleTime: 15_000,
    ...NETWORK_READ_RETRY,
  });
}
