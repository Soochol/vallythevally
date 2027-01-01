import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { KstDate } from "./generated/KstDate";
import type { StockStoryAnswer } from "./generated/StockStoryAnswer";
import type { SymbolCode } from "./generated/SymbolCode";
import { getJson } from "./http";

const STALE_MS = 5 * 60_000;

export function useStockStory(code: SymbolCode, date: KstDate | null, enabled: boolean) {
  return useQuery({
    queryKey: ["stock-story", code, date],
    queryFn: ({ signal }) => getJson<StockStoryAnswer>(`/api/symbols/${encodeURIComponent(code)}/story${date === null ? "" : `?date=${encodeURIComponent(date)}`}`, signal),
    placeholderData: keepPreviousData,
    staleTime: STALE_MS,
    enabled,
  });
}
