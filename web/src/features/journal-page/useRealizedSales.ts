import { type Query, queryOptions, useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { RealizedDaySale } from "../../api/realizedSales";
import type { DayRange } from "../../journal/realizedSales";
import { GC_TIME_MS, HISTORY_READ_RETRY, notConnected, STALE_MS } from "../../journal/tradingApi";
import { ordersRuntime } from "../../orders/start";

const REALIZED_SALES_QUERY_KEY = ["trading", "executions", "realized"] as const;
const WINDOWS_AT_ONCE = 10;

const salesKey = (accountRef: string | null, [from, to]: DayRange) => [...REALIZED_SALES_QUERY_KEY, accountRef ?? "", from, to] as const;

export const unsettledRealizedSales = (accountRef: string | null, today: string) => ({
  queryKey: [...REALIZED_SALES_QUERY_KEY, accountRef ?? ""],
  predicate: ({ queryKey, state }: Query) => state.data === undefined || queryKey.at(-1) === today,
});

async function fetchRealizedSales(accountRef: string | null, range: readonly [string, string]): Promise<readonly RealizedDaySale[]> {
  const runtime = ordersRuntime();
  if (runtime === null) throw notConnected();
  return runtime.orders.realizedSales(accountRef, range);
}

function combineRealizedSales(windows: readonly UseQueryResult<readonly RealizedDaySale[]>[]) {
  const received = windows.length > 0 && windows.every((window) => window.data !== undefined);
  return {
    data: received ? windows.flatMap((window) => window.data!) : undefined,
    receivedCount: windows.filter((window) => window.data !== undefined).length,
    failed: !received && windows.some((window) => window.isError),
  };
}

export function useRealizedSales(accountRef: string | null, windows: readonly DayRange[], enabled: boolean, today: string) {
  const queryClient = useQueryClient();
  const unread = windows.filter((window) => queryClient.getQueryData(salesKey(accountRef, window)) === undefined);
  const waiting = new Set(unread.slice(WINDOWS_AT_ONCE));
  return useQueries({
    queries: windows.map((window) =>
      queryOptions({
        queryKey: salesKey(accountRef, window),
        queryFn: () => fetchRealizedSales(accountRef, window),
        ...HISTORY_READ_RETRY,
        enabled: enabled && !waiting.has(window),
        staleTime: window[1] < today ? GC_TIME_MS : STALE_MS,
        gcTime: GC_TIME_MS,
      }),
    ),
    combine: combineRealizedSales,
  });
}
