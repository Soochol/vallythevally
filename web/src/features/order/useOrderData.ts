import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { KiwoomKey } from "../../api/generated/KiwoomKey";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { KIWOOM_KEYS_QUERY_KEY, ORDERS_QUERY_KEY, useKiwoomKeys } from "../../session/system";
import { useOutagePausedInterval } from "../status/useOutagePause";
import { accountNeedsReconnect, useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomOnlyLink } from "../../stores/kiwoomLink";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import type { CreditFundsState } from "../../orders/order/funds";
import { isNotCreditAccountError } from "../../orders/orders";
import { type OrderAccountChoice, webOrderLocked } from "./orderAccount";
import { buyingPowerOf, type Capacity, groupWithPending, type PriceGroup, splitOpenOrders } from "./orderRules";
import { orderableAfterHolds, spendableCash } from "./spendableCash";
import { type PendingWrite, pendingWrites } from "./pendingWrites";
import { fetchCommands, fetchCreditOrderable, fetchOpenOrders, fetchOrderable, getOrderFunding, subscribeOrderFunding } from "./orderApi";
import type { AccountUpdate } from "../../api/generated/contract/AccountUpdate";
import { detailOf, noticesOf } from "./orderLive";
import { accountQueryKey, balanceQueryKey, commandsQueryKey, creditOrderableAccountQueryKey, executionsQueryKey, openOrdersQueryKey, orderableAccountQueryKey } from "./orderQueryKeys";
import { guardOrderRead, ORDER_POLL_MS as POLL_MS, orderExecutionsQuery } from "./orderExecutionsQuery";
import { isRetryShown, ORDER_READ_RETRY, refreshAfterQuiet, refreshOrderQueries } from "./orderRefresh";
import { holdingOf, holdingsForFunding, sellOrderQuantity } from "./holdingSummary";
import { sellableQuantity } from "./orderCheck";
import type { AccountBalanceState } from "./useAccountBalance";
import { useAccountUpdates } from "../../orders/useAccountUpdates";
import { useLiveGate } from "../workspace/windowVisibility";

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
  } else if (current.broker === "kiwoom" && (account === undefined || account.market) && marketLink !== null && marketLink.state !== "connected") {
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

export function useOrderFunding(account: string | null): OrderFunding {
  return useSyncExternalStore(
    subscribeOrderFunding,
    () => getOrderFunding(account),
    () => "cash",
  );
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
  readonly stopGroups: ReadonlyMap<string, PriceGroup>;
  readonly afterHoursGroups: ReadonlyMap<string, PriceGroup>;
  readonly blocked: boolean;
  readonly capacity: Capacity;
  readonly orderable: TradingOrderable | null;
  readonly credit: CreditFundsState;
  readonly buyableProblem: string | null;
  readonly problem: OrderDataProblem | null;
  readonly openOrders: readonly TradingOpenOrder[];
  readonly openOrdersListedAt: number;
  readonly balance: TradingBalance | null;
  readonly executions: readonly TradingExecution[];
  readonly pending: readonly PendingWrite[];
  readonly stopPending: readonly PendingWrite[];
  readonly afterHoursPending: readonly PendingWrite[];
}

const NONE: readonly never[] = [];

type SellOrderedSource = Pick<OrderBoardData, "groups" | "stopGroups" | "afterHoursGroups" | "pending" | "stopPending" | "afterHoursPending" | "openOrdersListedAt">;

export const sellOrderedOf = (data: SellOrderedSource, code: string, credit: boolean): number =>
  sellOrderQuantity(data.groups, data.pending, code, data.openOrdersListedAt, credit)
  + sellOrderQuantity(data.stopGroups, data.stopPending, code, data.openOrdersListedAt, credit)
  + sellOrderQuantity(data.afterHoursGroups, data.afterHoursPending, code, data.openOrdersListedAt, credit);

const CREDIT_UNSUPPORTED_TEXT = "이 계좌는 신용 주문을 지원하지 않습니다";
const NOT_CREDIT_ACCOUNT_TEXT = "신용계좌가 아니어서 신용으로 주문할 수 없습니다";

function sellableQuantityOf(balance: TradingBalance | null, code: string, funding: OrderFunding, sellOrdered: number): number | null {
  if (balance === null) return null;
  return sellableQuantity(holdingOf(holdingsForFunding(balance, funding), code), sellOrdered);
}

export function useOpenOrders(account: string | null, open: boolean) {
  const client = useQueryClient();
  const live = useLiveGate(open);
  const pollMs = useOutagePausedInterval(POLL_MS);
  useAccountUpdates(live ? account : null, (notice: AccountUpdate) => {
    const detail = detailOf(notice);
    if (detail === null || account === null) {
      refreshOrderQueries(client, accountQueryKey(account));
      return;
    }
    noticesOf(client).hear(account, detail, { open: openOrdersQueryKey(account), balance: balanceQueryKey(account) });
    refreshAfterQuiet(client, account);
  });
  return useQuery({ queryKey: openOrdersQueryKey(account), queryFn: ({ signal }) => guardOrderRead(client, () => (account === null ? fetchOpenOrders(account, signal) : noticesOf(client).openAfter(account, () => fetchOpenOrders(account, signal)))), enabled: live, refetchInterval: live ? pollMs : false, staleTime: 0, ...ORDER_READ_RETRY });
}

export function useOrderData(
  account: string | null,
  code: string,
  open: boolean,
  referencePrice: number | null,
  balanceState: AccountBalanceState,
  creditSupported = true,
  funding: OrderFunding = "cash",
): OrderBoardData {
  const client = useQueryClient();
  const live = useLiveGate(open);
  const pollMs = useOutagePausedInterval(POLL_MS);
  const slowPollMs = useOutagePausedInterval(POLL_MS * 3);
  const openOrders = useOpenOrders(account, open);
  const guardOrders = <T,>(run: () => Promise<T>): Promise<T> => guardOrderRead(client, run);
  const commands = useQuery({ queryKey: commandsQueryKey(account), queryFn: ({ signal }) => guardOrders(() => fetchCommands(account, signal)), enabled: live, refetchInterval: live ? pollMs : false, staleTime: 0, ...ORDER_READ_RETRY });
  const executions = useQuery({ ...orderExecutionsQuery(client, account), enabled: live, refetchInterval: live ? slowPollMs : false });
  const orderableEnabled = live && referencePrice !== null;
  const buyable = useQuery({
    queryKey: [...orderableAccountQueryKey(account), code, "buy"],
    queryFn: ({ signal }) => guardOrders(() => spendableCash.read(() => fetchOrderable(account, code, "buy", referencePrice!, signal))),
    enabled: orderableEnabled,
    refetchInterval: live ? slowPollMs : false,
    staleTime: POLL_MS,
    ...ORDER_READ_RETRY,
  });
  const creditOrderableEnabled = orderableEnabled && creditSupported;
  const creditBuyable = useQuery({ queryKey: [...creditOrderableAccountQueryKey(account), code], queryFn: ({ signal }) => guardOrders(() => fetchCreditOrderable(account, code, referencePrice!, signal)), enabled: creditOrderableEnabled, refetchInterval: (query) => (live && !isNotCreditAccountError(query.state.error) ? slowPollMs : false), staleTime: POLL_MS, ...ORDER_READ_RETRY });
  const wasLiveRef = useRef(live);
  useEffect(() => {
    if (!wasLiveRef.current && live) {
      if (!executions.isStale) void client.invalidateQueries({ queryKey: executionsQueryKey(account) });
      if (referencePrice !== null && !buyable.isStale) {
        void client.invalidateQueries({ queryKey: [...orderableAccountQueryKey(account), code, "buy"] });
      }
      if (referencePrice !== null && creditSupported && !creditBuyable.isStale) {
        void client.invalidateQueries({ queryKey: [...creditOrderableAccountQueryKey(account), code] });
      }
    }
    wasLiveRef.current = live;
  }, [live, client, account, code, referencePrice, creditSupported, executions.isStale, buyable.isStale, creditBuyable.isStale]);
  const balance = balanceState.data;
  const orders = openOrders.data?.orders;
  const writes = useSyncExternalStore(pendingWrites.subscribe, pendingWrites.snapshot);
  const heldCash = useSyncExternalStore(spendableCash.subscribe, () => spendableCash.basisOf(account, buyable.data).held);
  const fetchedAt = openOrders.dataUpdatedAt;
  useEffect(() => { if (orders) pendingWrites.observe(code, { orders, at: fetchedAt }); }, [orders, fetchedAt, code]);
  const split = useMemo(() => splitOpenOrders(orders ?? NONE, writes), [orders, writes]);
  const groups = useMemo(() => groupWithPending(split.regular.orders, split.regular.writes, code), [split, code]);
  const stopGroups = useMemo(() => groupWithPending(split.stop.orders, split.stop.writes, code), [split, code]);
  const afterHoursGroups = useMemo(() => groupWithPending(split.afterHours.orders, split.afterHours.writes, code), [split, code]);
  const orderableStartedSeq = buyable.data?.startedSeq ?? 0;
  const effectiveOrderable = useMemo(
    () => orderableAfterHolds(buyable.data?.orderable ?? null, heldCash),
    [buyable.data?.orderable, heldCash],
  );
  const credit = useMemo<CreditFundsState>(() => {
    if (!creditSupported) return { kind: "unavailable", cause: "unsupported_account", reason: CREDIT_UNSUPPORTED_TEXT };
    if (isNotCreditAccountError(creditBuyable.error)) return { kind: "unavailable", cause: "not_credit_account", reason: NOT_CREDIT_ACCOUNT_TEXT };
    if (creditBuyable.isError) {
      return {
        kind: "unavailable",
        cause: "query_failed",
        reason: creditBuyable.error instanceof Error ? creditBuyable.error.message : "신용 주문 가능 금액을 불러오지 못했습니다",
      };
    }
    if (creditBuyable.data !== undefined) return { kind: "ready", data: creditBuyable.data };
    return { kind: "loading" };
  }, [creditSupported, creditBuyable.isError, creditBuyable.error, creditBuyable.data]);
  const buyingPowers = useMemo(() => ({
    cash: buyingPowerOf(funding === "credit" ? "cash_margin" : funding, effectiveOrderable, credit),
    credit: buyingPowerOf("credit", effectiveOrderable, credit),
  }), [effectiveOrderable, credit, funding]);
  const sellable = sellableQuantityOf(balance, code, funding, sellOrderedOf({ groups, stopGroups, afterHoursGroups, pending: split.regular.writes, stopPending: split.stop.writes, afterHoursPending: split.afterHours.writes, openOrdersListedAt: fetchedAt }, code, funding === "credit"));
  const capacity = useMemo<Capacity>(() => ({
    sellableQuantity: sellable,
    buying: funding === "credit" ? buyingPowers.credit : buyingPowers.cash,
    cashBuying: buyingPowers.cash,
    creditBuying: buyingPowers.credit,
    cashBasis: { account, startedSeq: orderableStartedSeq, held: heldCash },
  }), [buyingPowers, funding, sellable, account, orderableStartedSeq, heldCash]);

  const problem: OrderDataProblem | null = (() => {
    if (!open) return null;
    const reads = [
      { name: "미체결", isError: openOrders.isError, refreshing: isRetryShown(openOrders), updatedAt: openOrders.dataUpdatedAt, refetch: () => { void openOrders.refetch(); } },
      { name: "주문 상태", isError: commands.isError, refreshing: isRetryShown(commands), updatedAt: commands.dataUpdatedAt, refetch: () => { void commands.refetch(); } },
      { name: "잔고", isError: balanceState.isError, refreshing: balanceState.isRefreshing, updatedAt: balanceState.updatedAt, refetch: balanceState.refetch },
      { name: "체결 내역", isError: executions.isError, refreshing: isRetryShown(executions), updatedAt: executions.dataUpdatedAt, refetch: () => { void executions.refetch(); } },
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
    stopGroups,
    afterHoursGroups,
    blocked: commands.data?.blocked ?? false,
    openOrders: orders ?? NONE,
    openOrdersListedAt: fetchedAt,
    balance,
    executions: executions.data?.executions ?? NONE,
    orderable: effectiveOrderable,
    credit,
    capacity,
    buyableProblem: open ? (buyable.error?.message ?? null) : null,
    problem,
    pending: split.regular.writes,
    stopPending: split.stop.writes,
    afterHoursPending: split.afterHours.writes,
  };
}
