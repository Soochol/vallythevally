import { useQuery } from "@tanstack/react-query";
import type { StockStoryAnswer } from "./generated/StockStoryAnswer";
import type { SymbolCode } from "./generated/SymbolCode";
import { getJson } from "./http";

const STALE_MS = 5 * 60_000;

export function useStockStory(code: SymbolCode, enabled: boolean) {
  return useQuery({
    queryKey: ["stock-story", code],
    queryFn: ({ signal }) => getJson<StockStoryAnswer>(`/api/symbols/${encodeURIComponent(code)}/story`, signal),
    staleTime: STALE_MS,
    enabled,
  });
}
