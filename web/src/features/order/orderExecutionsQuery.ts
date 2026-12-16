import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { invalidateOrdersOnStaleError } from "../../session/system";
import { observeOrderExecutions } from "../../stores/orderSound";
import { fetchExecutions } from "./orderApi";
import { executionsQueryKey } from "./orderQueryKeys";
import { ORDER_READ_RETRY } from "./orderRefresh";

export const ORDER_POLL_MS = 5000;

export function guardOrderRead<T>(client: QueryClient, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    invalidateOrdersOnStaleError(client, error);
    throw error;
  });
}

export function orderExecutionsQuery(client: QueryClient, account: string | null) {
  return queryOptions({
    queryKey: executionsQueryKey(account),
    queryFn: ({ signal }) =>
      guardOrderRead(client, async () => {
        const data = await fetchExecutions(account, signal);
        observeOrderExecutions(client, data);
        return data;
      }),
    staleTime: ORDER_POLL_MS,
    ...ORDER_READ_RETRY,
  });
}
