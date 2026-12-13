import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { KiwoomKey } from "../../api/generated/KiwoomKey";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { invalidateOrdersOnStaleError, KIWOOM_KEYS_QUERY_KEY, ORDERS_QUERY_KEY, useKiwoomKeys } from "../../session/system";
import { useOutagePausedInterval } from "../status/useOutagePause";
import { accountNeedsReconnect, useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomOnlyLink } from "../../stores/kiwoomLink";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { type OrderAccountChoice, webOrderLocked } from "./orderAccount";
import { buyingPowerOf, type Capacity, groupWithPending, type PriceGroup } from "./orderRules";
import { observeOrderExecutions } from "../../stores/orderSound";
import { type PendingWrite, pendingWrites } from "./pendingWrites";
import { fetchCommands, fetchExecutions, fetchOpenOrders, fetchOrderable } from "./orderApi";
import type { AccountUpdate } from "../../api/generated/contract/AccountUpdate";
import { detailOf, noticesOf } from "./orderLive";
import { accountQueryKey, balanceQueryKey, commandsQueryKey, executionsQueryKey, openOrdersQueryKey, orderableAccountQueryKey } from "./orderQueryKeys";
import { isRetryingRateLimit, ORDER_READ_RETRY, refreshAfterQuiet, refreshOrderQueries } from "./orderRefresh";
import { holdingOf } from "./holdingSummary";
import type { AccountBalanceState } from "./useAccountBalance";
import { useGatewayAccountUpdates } from "../../gateway/useAccountUpdates";
import { useLiveGate } from "../workspace/windowVisibility";

const POLL_MS = 5000;

export interface OrderAccess {
  readonly open: boolean;
  readonly reason: string | null;
}

export const DISCONNECTED_REASON = "연결되지 않아 주문할 수 없습니다";

export function orderAccessOf(
  choice: OrderAccountChoice,
  marketLink: KiwoomLinkStatus | null,
  keys: readonly KiwoomKey[] | undefined,
  needsReconnect = false,
): OrderAccess {
  if (!choice.current) return { open: false, reason: "주문 사용 상태를 확인하는 중입니다" };
  const current = choice.current;
  if (webOrderLocked(current.broker)) return { open: false, reason: null };
  if (needsReconnect) return { open: false, reason: DISCONNECTED_REASON };
  const account = current.keyId === null ? undefined : choice.accounts.find((item) => item.keyId === current.keyId);
  const key = current.keyId === null ? undefined : keys?.find((item) => item.keyId === current.keyId);
  if (key !== undefined) {
    if (key.link.state !== "connected") return { open: false, reason: DISCONNECTED_REASON };
  } else if (current.broker !== "kis" && (account === undefined || account.market) && marketLink !== null && marketLink.state !== "connected") {
    return { open: false, reason: DISCONNECTED_REASON };
  }
  if (current.state !== "on") return { open: false, reason: current.message || "주문 사용이 꺼져 있습니다" };
  return { open: true, reason: null };
}

export function useOrderAccess(choice: OrderAccountChoice): OrderAccess {
  const queryClient = useQueryClient();
  const live = useLiveGate();
  const link = useKiwoomOnlyLink();
  const keys = useKiwoomKeys(live ? POLL_MS : false, live).data?.keys;
  const needsReconnect = useKeyPresenceStore((state) => accountNeedsReconnect(state, choice.current?.ref ?? null));
  const lastLinkState = useRef(link?.state);
  useEffect(() => {
    if (lastLinkState.current === link?.state) return;
    lastLinkState.current = link?.state;
    void queryClient.invalidateQueries({ queryKey: KIWOOM_KEYS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
  }, [link?.state, queryClient]);
  return orderAccessOf(choice, link, keys, needsReconnect);
}

export interface OrderDataProblem {
  readonly kind: "failed" | "refreshing";
  readonly label: string;
  readonly staleSince: number | null;
  readonly ordersStale: boolean;
  readonly retry: () => void;
}

export interface OrderBoardData {
  readonly groups: ReadonlyMap<string, PriceGroup>;
  readonly blocked: boolean;
  readonly capacity: Capacity;
  readonly orderable: TradingOrderable | null;
  readonly buyableProblem: string | null;
  readonly problem: OrderDataProblem | null;
  readonly openOrders: readonly TradingOpenOrder[];
  readonly openOrdersListedAt: number;
  readonly balance: TradingBalance | null;
  readonly executions: readonly TradingExecution[];
  readonly pending: readonly PendingWrite[];
}

function sellableQuantityOf(balance: TradingBalance | null, code: string): number | null {
  if (balance === null) return null;
  return holdingOf(balance.holdings, code)?.sellableQuantity ?? 0;
}

const NONE: readonly never[] = [];

export function useOrderData(
  account: string | null,
  code: string,
  open: boolean,
  referencePrice: number | null,
  balanceState: AccountBalanceState,
): OrderBoardData {
  const client = useQueryClient();
  const live = useLiveGate(open);
  const pollMs = useOutagePausedInterval(POLL_MS);
  const slowPollMs = useOutagePausedInterval(POLL_MS * 3);
  useGatewayAccountUpdates(live ? account : null, (notice?: AccountUpdate) => {
    const detail = detailOf(notice);
    if (detail === null || account === null) {
      refreshOrderQueries(client, accountQueryKey(account));
      return;
    }
    noticesOf(client).hear(account, detail, { open: openOrdersQueryKey(account), balance: balanceQueryKey(account) });
    refreshAfterQuiet(client, account);
  });
  const guardOrders = <T,>(run: () => Promise<T>): Promise<T> =>
    run().catch((error: unknown) => {
      invalidateOrdersOnStaleError(client, error);
      throw error;
    });
  const openOrders = useQuery({ queryKey: openOrdersQueryKey(account), queryFn: ({ signal }) => guardOrders(() => (account === null ? fetchOpenOrders(account, signal) : noticesOf(client).openAfter(account, () => fetchOpenOrders(account, signal)))), enabled: live, refetchInterval: live ? pollMs : false, staleTime: 0, ...ORDER_READ_RETRY });
  const commands = useQuery({ queryKey: commandsQueryKey(account), queryFn: ({ signal }) => guardOrders(() => fetchCommands(account, signal)), enabled: live, refetchInterval: live ? pollMs : false, staleTime: 0, ...ORDER_READ_RETRY });
  const executions = useQuery({
    queryKey: executionsQueryKey(account),
    queryFn: ({ signal }) =>
      guardOrders(async () => {
        const data = await fetchExecutions(account, signal);
        observeOrderExecutions(client, data);
        return data;
      }),
    enabled: live,
    refetchInterval: live ? slowPollMs : false,
    staleTime: POLL_MS,
    ...ORDER_READ_RETRY,
  });
  const orderableEnabled = live && referencePrice !== null;
  const buyable = useQuery({ queryKey: [...orderableAccountQueryKey(account), code, "buy"], queryFn: ({ signal }) => guardOrders(() => fetchOrderable(account, code, "buy", referencePrice!, signal)), enabled: orderableEnabled, refetchInterval: live ? slowPollMs : false, staleTime: POLL_MS, ...ORDER_READ_RETRY });
  const wasLiveRef = useRef(live);
  useEffect(() => {
    if (!wasLiveRef.current && live) {
      if (!executions.isStale) void client.invalidateQueries({ queryKey: executionsQueryKey(account) });
      if (referencePrice !== null && !buyable.isStale) {
        void client.invalidateQueries({ queryKey: [...orderableAccountQueryKey(account), code, "buy"] });
      }
    }
    wasLiveRef.current = live;
  }, [live, client, account, code, referencePrice, executions.isStale, buyable.isStale]);
  const balance = balanceState.data;
  const orders = openOrders.data?.orders;
  const writes = useSyncExternalStore(pendingWrites.subscribe, pendingWrites.snapshot);
  const fetchedAt = openOrders.dataUpdatedAt;
  useEffect(() => { if (orders) pendingWrites.observe(code, { orders, at: fetchedAt }); }, [orders, fetchedAt, code]);
  const groups = useMemo(() => groupWithPending(orders ?? NONE, writes, code), [orders, writes, code]);
  const capacity = useMemo(() => ({ sellableQuantity: sellableQuantityOf(balance, code), buying: buyingPowerOf(buyable.data ?? null) }), [balance, buyable.data, code]);

  const problem: OrderDataProblem | null = (() => {
    if (!open) return null;
    const reads = [
      { name: "미체결", isError: openOrders.isError, refreshing: isRetryingRateLimit(openOrders), updatedAt: openOrders.dataUpdatedAt, refetch: () => { void openOrders.refetch(); } },
      { name: "주문 상태", isError: commands.isError, refreshing: isRetryingRateLimit(commands), updatedAt: commands.dataUpdatedAt, refetch: () => { void commands.refetch(); } },
      { name: "잔고", isError: balanceState.isError, refreshing: balanceState.isRefreshing, updatedAt: balanceState.updatedAt, refetch: balanceState.refetch },
      { name: "체결 내역", isError: executions.isError, refreshing: isRetryingRateLimit(executions), updatedAt: executions.dataUpdatedAt, refetch: () => { void executions.refetch(); } },
    ];
    const failed = reads.filter((read) => read.isError && !read.refreshing);
    const shown = failed.length > 0 ? failed : reads.filter((read) => read.refreshing);
    if (shown.length === 0) return null;
    const kind = failed.length > 0 ? "failed" : "refreshing";
    const timestamps = shown.map((read) => read.updatedAt).filter((ts) => ts > 0);
    return {
      kind,
      label: `${shown[0]!.name} ${kind === "failed" ? "조회 실패" : "갱신 중"}`,
      staleSince: timestamps.length > 0 ? Math.min(...timestamps) : null,
      ordersStale: kind === "failed" && (openOrders.isError || commands.isError),
      retry: () => {
        for (const read of shown) read.refetch();
      },
    };
  })();

  return {
    groups,
    blocked: commands.data?.blocked ?? false,
    openOrders: orders ?? NONE,
    openOrdersListedAt: fetchedAt,
    balance,
    executions: executions.data?.executions ?? NONE,
    orderable: buyable.data ?? null,
    capacity,
    buyableProblem: open ? (buyable.error?.message ?? null) : null,
    problem,
    pending: writes,
  };
}
