import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { OrderCancelInput } from "../../api/generated/OrderCancelInput";
import type { OrderModifyInput } from "../../api/generated/OrderModifyInput";
import type { OrderPlaceInput } from "../../api/generated/OrderPlaceInput";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { Broker } from "../../api/generated/Broker";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { ApiRequestError } from "../../api/http";
import { type AcceptedCancelInput, type CancelBatchResult, type CancelBatchWatch, type CancelPricesInput, type DirectOrders, type PlaceHandOver } from "../../orders/orders";
import { ordersRuntime } from "../../orders/start";
import { capabilitiesOf } from "../../orders/order/orderCapabilities";

const NOT_CONNECTED_TEXT = "연결 안 됨";

const notConnectedError = (): ApiRequestError => new ApiRequestError("not_prepared", NOT_CONNECTED_TEXT, { reason: "not_connected" });

const gateway = (): DirectOrders | null => ordersRuntime()?.orders ?? null;

function withOrders<T>(run: (orders: DirectOrders) => Promise<T>): Promise<T> {
  const orders = gateway();
  if (orders === null) return Promise.reject(notConnectedError());
  return run(orders);
}

export const accountCapabilities = (account: string | null, broker: Broker): TradingCapabilities => (account === null ? null : gateway()?.capabilitiesOf(account)) ?? capabilitiesOf(broker);

export const placeOrder = (input: OrderPlaceInput, handOver?: PlaceHandOver) => withOrders((orders) => orders.place(input, handOver));
export const modifyOrder = (input: OrderModifyInput) => withOrders((orders) => orders.modify(input));
export const cancelOrder = (input: OrderCancelInput) => withOrders((orders) => orders.cancel(input));

export type CancelRoute =
  | { readonly kind: "engine"; readonly cancelPrices: (input: CancelPricesInput, watch: CancelBatchWatch) => Promise<CancelBatchResult> };

export function cancelRoute(): CancelRoute | null {
  const orders = gateway();
  return orders === null ? null : { kind: "engine", cancelPrices: (input, watch) => orders.cancelBatch(input, watch) };
}

export const cancelAccepted = (input: AcceptedCancelInput): Promise<CancelBatchResult> => withOrders((orders) => orders.cancelAccepted(input));
export const reconcileOrders = (account: string | null) => withOrders((orders) => orders.reconcile(account));

export const fetchOpenOrders = (account: string | null, _signal?: AbortSignal) => withOrders((orders) => orders.openOrders(account));
export const fetchCommands = (account: string | null, _signal?: AbortSignal) => withOrders((orders) => orders.commands(account));
export const fetchOrderable = (account: string | null, code: string, side: OrderSide, price: number, _signal?: AbortSignal) =>
  withOrders((orders) => orders.orderable(account, code, side, price));
export const fetchCreditOrderable = (account: string | null, code: string, price: number, _signal?: AbortSignal) =>
  withOrders((orders) => orders.creditOrderable(account, code, price));
export const fetchFunds = (account: string | null, _signal?: AbortSignal) => withOrders((orders) => orders.funds(account));
export const fetchBalance = (account: string | null, _signal?: AbortSignal) => withOrders((orders) => orders.balance(account));
export const fetchExecutions = (account: string | null, _signal?: AbortSignal) => withOrders((orders) => orders.executions(account));
export const fetchOrderEvents = (account: string | null, day: string) => withOrders((orders) => orders.orderEvents(account, day));
export const fetchAccountNumber = (account: string | null, _signal?: AbortSignal) => withOrders((orders) => orders.accountNumber(account));

export const getOrderFunding = (account: string | null): OrderFunding =>
  account === null ? "cash" : (gateway()?.funding(account) ?? "cash");

export const setOrderFunding = (funding: OrderFunding, account: string | null): OrderFunding => {
  if (account === null) return "cash";
  return gateway()?.setFunding(funding, account) ?? "cash";
};

export const subscribeOrderFunding = (listener: () => void): (() => void) =>
  gateway()?.subscribeFunding(listener) ?? (() => {});
