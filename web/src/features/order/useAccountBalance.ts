import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import { invalidateOrdersOnStaleError } from "../../session/system";
import { EXECUTION_FORENSICS_QUERY_KEY, TRADING_EXECUTION_HISTORY_QUERY_KEY } from "../../journal/tradingApi";
import { marketSocket, quoteBook } from "../../stores/realtime";
import { fetchBalance } from "./orderApi";
import { noticesOf } from "./orderLive";
import { isRetryingRateLimit, ORDER_READ_RETRY, refreshOrderQueries } from "./orderRefresh";
import { observeOrderFill } from "../../stores/orderSound";
import { balanceQueryKey, ORDER_QUERY_KEY } from "./orderQueryKeys";
import { useOutagePausedInterval } from "../status/useOutagePause";
import { useLiveGate } from "../workspace/windowVisibility";

export const BALANCE_POLL_MS = 15_000;

class BalanceHub {
  private readonly accounts = new Map<string | null, number>();
  private stop: (() => void) | null = null;
  private wasClosed = false;

  constructor(private readonly client: QueryClient) {}

  acquire(account: string | null): () => void {
    this.accounts.set(account, (this.accounts.get(account) ?? 0) + 1);
    if (this.stop === null) this.start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.accounts.get(account) ?? 0) - 1;
      if (next > 0) this.accounts.set(account, next);
      else this.accounts.delete(account);
      if (this.accounts.size === 0) this.teardown();
    };
  }

  private start(): void {
    this.wasClosed = false;
    const stopWatch = marketSocket.watch((connection) => {
      if (connection.socket === "closed") {
        this.wasClosed = true;
      } else if (connection.socket === "open" && this.wasClosed) {
        this.wasClosed = false;
        for (const account of this.accounts.keys()) {
          void this.client.invalidateQueries({ queryKey: balanceQueryKey(account) });
        }
      }
    });
    const stopAccount = marketSocket.watchTradingAccount((changed) => {
      if (this.accounts.has(changed.accountRef)) {
        if (changed.fill) observeOrderFill(this.client, changed.accountRef, changed.fill);
        refreshOrderQueries(this.client, ORDER_QUERY_KEY);
        void this.client.invalidateQueries({ queryKey: EXECUTION_FORENSICS_QUERY_KEY });
        void this.client.invalidateQueries({ queryKey: TRADING_EXECUTION_HISTORY_QUERY_KEY });
      }
    });
    this.stop = () => {
      stopWatch();
      stopAccount();
    };
  }

  private teardown(): void {
    this.stop?.();
    this.stop = null;
    this.wasClosed = false;
  }
}

const hubs = new WeakMap<QueryClient, BalanceHub>();

function hubOf(client: QueryClient): BalanceHub {
  let hub = hubs.get(client);
  if (hub === undefined) {
    hub = new BalanceHub(client);
    hubs.set(client, hub);
  }
  return hub;
}

export interface AccountBalanceState {
  readonly data: TradingBalance | null;
  readonly isError: boolean;
  readonly isRefreshing: boolean;
  readonly updatedAt: number;
  readonly refetch: () => void;
}

export function useAccountBalance(account: string | null, enabled: boolean): AccountBalanceState {
  const client = useQueryClient();
  const live = useLiveGate(enabled);
  const pollMs = useOutagePausedInterval(BALANCE_POLL_MS);
  const balance = useQuery({
    queryKey: balanceQueryKey(account),
    queryFn: ({ signal }) =>
      (account === null ? fetchBalance(account, signal) : noticesOf(client).balanceAfter(account, () => fetchBalance(account, signal))).catch((error: unknown) => {
        invalidateOrdersOnStaleError(client, error);
        throw error;
      }),
    enabled: live,
    refetchInterval: live ? pollMs : false,
    refetchOnMount: "always",
    staleTime: 0,
    ...ORDER_READ_RETRY,
  });

  useEffect(() => {
    if (!enabled) return;
    return hubOf(client).acquire(account);
  }, [client, enabled, account]);

  const codesKey = live ? (balance.data?.holdings ?? []).map((holding) => holding.code).join("\0") : "";
  useEffect(() => {
    if (codesKey === "") return;
    return quoteBook.lease(codesKey.split("\0"), { front: true });
  }, [codesKey]);

  return {
    data: balance.data ?? null,
    isError: balance.isError,
    isRefreshing: isRetryingRateLimit(balance),
    updatedAt: balance.dataUpdatedAt,
    refetch: () => {
      void balance.refetch();
    },
  };
}
