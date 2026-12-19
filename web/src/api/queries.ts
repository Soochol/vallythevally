import { keepPreviousData, QueryClient, QueryClientContext, useQueries, useQuery } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import type { Fundamentals } from "./generated/Fundamentals";
import type { SymbolCode } from "./generated/SymbolCode";
import type { SymbolInfo } from "./generated/SymbolInfo";
import { fundamentalsEpoch } from "./fundamentalsFreshness";
import { getJson } from "./http";
import { useMarketSessionSeconds } from "./serverClock";
import { useServerCalendarStore } from "./serverMode";
import { tradingHoursForTime } from "../lib/marketSession";

const SEARCH_DEBOUNCE_MS = 100;

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

export type SymbolSearchFilters = Partial<Pick<SymbolInfo, "market" | "kind">>;

/** 검색 결과와 그 결과를 낸 검색어. 이전 결과가 남아 보이는 동안에도 어느 입력의 답인지 알 수 있다. */
export interface SearchResult {
  q: string;
  filters: SymbolSearchFilters;
  rows: SymbolInfo[];
}

export function symbolSearchQuery(q: string, filters: SymbolSearchFilters = {}) {
  const params = new URLSearchParams(filters);
  const suffix = params.size ? `&${params}` : "";
  return {
    queryKey: ["symbols", q, filters.market, filters.kind] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<SearchResult> => ({
      q,
      filters,
      rows: await getJson<SymbolInfo[]>(`/api/symbols?q=${encodeURIComponent(q)}${suffix}`, signal),
    }),
    enabled: q !== "",
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  };
}

/** `GET /api/symbols?q=`. 정규화한 입력을 받는다. 빈 입력이면 서버를 부르지 않는다(D5). */
export function useSymbolSearch(normalized: string, filters: SymbolSearchFilters = {}) {
  const q = useDebounced(normalized, SEARCH_DEBOUNCE_MS);
  return { ...useQuery(symbolSearchQuery(q, filters)), query: q };
}

const DETACHED_QUERY_CLIENT = new QueryClient({
  defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } },
});

/** `GET /api/symbols/:code`. 없으면 unknown_symbol. */
export function useSymbolInfo(code: SymbolCode | null) {
  const queryClient = useContext(QueryClientContext);
  return useQuery(symbolInfoQuery(code ?? "", queryClient !== undefined), queryClient ?? DETACHED_QUERY_CLIENT);
}

export function fetchSymbolInfo(code: SymbolCode, signal?: AbortSignal): Promise<SymbolInfo> {
  return getJson<SymbolInfo>(`/api/symbols/${encodeURIComponent(code)}`, signal);
}

export const symbolInfoQuery = (code: SymbolCode, enabled = true) => ({
  queryKey: ["symbol", code],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchSymbolInfo(code, signal),
  enabled: enabled && code !== "",
  staleTime: Infinity,
});

export function useSymbolInfosQuery(
  codes: readonly SymbolCode[],
  options?: { readonly enabled?: boolean },
): { readonly data: SymbolInfo[]; readonly isPending: boolean } {
  const enabled = options?.enabled ?? true;
  return useQueries({
    queries: codes.map((code) => symbolInfoQuery(code, enabled)),
    combine: (results) => ({
      data: results.flatMap((r) => (r.data ? [r.data] : [])),
      isPending: enabled && results.some((r) => r.isPending),
    }),
  });
}

export function useSymbolInfos(
  codes: readonly SymbolCode[],
  options?: { readonly enabled?: boolean },
): SymbolInfo[] {
  return useSymbolInfosQuery(codes, options).data;
}

const FUNDAMENTALS_STALE_MS = 60_000;
const FUNDAMENTALS_CATCH_UP_MS = 30_000;

interface ReceivedFundamentals extends Fundamentals {
  readonly receivedEpoch: string;
}

export function useFundamentals(code: SymbolCode) {
  const nowSeconds = useMarketSessionSeconds(true, false);
  const tradingHours = useServerCalendarStore((s) => s.tradingHours);
  const epoch = fundamentalsEpoch(nowSeconds, tradingHoursForTime(nowSeconds, tradingHours));
  const query = useQuery({
    queryKey: ["fundamentals", code],
    queryFn: async ({ signal }): Promise<ReceivedFundamentals> => ({
      ...(await getJson<Fundamentals>(`/api/symbols/${encodeURIComponent(code)}/fundamentals`, signal)),
      receivedEpoch: epoch,
    }),
    staleTime: ({ state }) => (state.data?.receivedEpoch === epoch ? FUNDAMENTALS_STALE_MS : 0),
    refetchInterval: ({ state }) => (state.data === undefined || state.data.receivedEpoch === epoch ? false : FUNDAMENTALS_CATCH_UP_MS),
  });
  const received = query.data?.receivedEpoch === epoch;
  const { refetch } = query;
  useEffect(() => {
    if (!received) void refetch({ cancelRefetch: false });
  }, [received, epoch, refetch]);
  return query;
}
