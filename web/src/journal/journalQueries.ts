import { queryOptions, type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EntryContexts } from "../api/generated/EntryContexts";
import { NETWORK_READ_RETRY } from "../api/retry";
import { isPublicMode } from "../api/serverMode";
import { ordersRuntime } from "../orders/start";
import type { AskedDays } from "./publicHistory";
import { fetchTradingExecutionHistory, GC_TIME_MS, STALE_MS, tradingExecutionHistoryQuery } from "./tradingApi";

const ENTRY_CONTEXTS_QUERY_KEY = ["trading", "executions", "context"] as const;

export function useTradingExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  enabled: boolean,
  wantedDay?: () => string | null,
  asked: AskedDays = "all",
) {
  const query = tradingExecutionHistoryQuery(accountRef, range, enabled, asked);
  return useQuery({
    ...query,
    queryFn: ({ client, signal }) =>
      fetchTradingExecutionHistory(accountRef, range, signal, (partial) => {
        const shown = client.getQueryData(query.queryKey);
        if (shown === undefined || shown.history.pendingDays > 0) client.setQueryData(query.queryKey, partial);
      }, wantedDay, asked),
  });
}

export async function fetchEntryContexts(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
  queryClient?: QueryClient,
): Promise<EntryContexts> {
  if (!isPublicMode() && ordersRuntime() === null) {
    return { accountRef: accountRef ?? "", from: range?.[0] ?? "", to: range?.[1] ?? "", items: [], pendingDays: 0 };
  }
  const { fetchPublicEntryContexts } = await import("./journalDocuments");
  return fetchPublicEntryContexts(accountRef, range, signal, undefined, queryClient);
}

export function useEntryContexts(
  accountRef: string | null,
  range: readonly [string, string] | null,
  historyStamp: number,
  enabled: boolean,
) {
  const queryClient = useQueryClient();
  return useQuery(
    queryOptions({
      queryKey: [...ENTRY_CONTEXTS_QUERY_KEY, accountRef ?? "", range?.[0] ?? "all", range?.[1] ?? "all", historyStamp],
      queryFn: ({ signal }) => fetchEntryContexts(accountRef, range, signal, queryClient),
      enabled,
      staleTime: STALE_MS,
      gcTime: GC_TIME_MS,
      ...NETWORK_READ_RETRY,
      placeholderData: (previous) => previous,
    }),
  );
}
