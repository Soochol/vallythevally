import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateOrdersOnStaleError } from "../../session/system";
import { fetchFunds } from "./orderApi";
import { fundsQueryKey } from "./orderQueryKeys";
import { ORDER_READ_RETRY } from "./orderRefresh";

export function useAccountFunds(account: string | null) {
  const client = useQueryClient();
  return useQuery({
    queryKey: fundsQueryKey(account),
    queryFn: ({ signal }) =>
      fetchFunds(account, signal).catch((error: unknown) => {
        invalidateOrdersOnStaleError(client, error);
        throw error;
      }),
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    ...ORDER_READ_RETRY,
  });
}
