import { useQuery } from "@tanstack/react-query";
import type { GlobalIndicesSnapshot } from "./generated/GlobalIndicesSnapshot";
import { getJson } from "./http";
import { NETWORK_READ_RETRY } from "./retry";

export const GLOBAL_INDICES_QUERY_KEY = ["market-overview", "global-indices"] as const;

export const fetchGlobalIndices = (signal?: AbortSignal): Promise<GlobalIndicesSnapshot> =>
  getJson<GlobalIndicesSnapshot>("/api/market-overview/global-indices", signal);

export function useGlobalIndices(enabled = true) {
  return useQuery({
    enabled,
    queryKey: GLOBAL_INDICES_QUERY_KEY,
    queryFn: ({ signal }) => fetchGlobalIndices(signal),
    refetchInterval: 30_000,
    staleTime: 15_000,
    ...NETWORK_READ_RETRY,
  });
}
