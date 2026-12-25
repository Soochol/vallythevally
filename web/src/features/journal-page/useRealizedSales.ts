import { queryOptions, useQueries, type UseQueryResult } from "@tanstack/react-query";
import type { RealizedDaySale } from "../../api/realizedSales";
import type { DayRange } from "../../journal/realizedSales";
import { GC_TIME_MS, HISTORY_READ_RETRY, notConnected, STALE_MS } from "../../journal/tradingApi";
import { ordersRuntime } from "../../orders/start";

export const REALIZED_SALES_QUERY_KEY = ["trading", "executions", "realized"] as const;

async function fetchRealizedSales(accountRef: string | null, range: readonly [string, string]): Promise<readonly RealizedDaySale[]> {
  const runtime = ordersRuntime();
  if (runtime === null) throw notConnected();
  return runtime.orders.realizedSales(accountRef, range);
}

function combineRealizedSales(windows: readonly UseQueryResult<readonly RealizedDaySale[]>[]) {
  const received = windows.length > 0 && windows.every((window) => window.data !== undefined);
  return {
    data: received ? windows.flatMap((window) => window.data!) : undefined,
    failed: !received && windows.some((window) => window.isError),
  };
}

export function useRealizedSales(accountRef: string | null, windows: readonly DayRange[], enabled: boolean, today: string) {
  return useQueries({
    queries: windows.map((window) =>
      queryOptions({
        queryKey: [...REALIZED_SALES_QUERY_KEY, accountRef ?? "", window[0], window[1]],
        queryFn: () => fetchRealizedSales(accountRef, window),
        ...HISTORY_READ_RETRY,
        enabled,
        staleTime: window[1] < today ? GC_TIME_MS : STALE_MS,
        gcTime: GC_TIME_MS,
      }),
    ),
    combine: combineRealizedSales,
  });
}
