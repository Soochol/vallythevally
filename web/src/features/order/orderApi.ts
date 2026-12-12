import type { OrderCancelBatchInput } from "../../api/generated/OrderCancelBatchInput";
import type { OrderCancelInput } from "../../api/generated/OrderCancelInput";
import type { OrderCommand } from "../../api/generated/OrderCommand";
import type { OrderCommands } from "../../api/generated/OrderCommands";
import type { OrderModifyInput } from "../../api/generated/OrderModifyInput";
import type { OrderPlaceInput } from "../../api/generated/OrderPlaceInput";
import type { OrderReconciliation } from "../../api/generated/OrderReconciliation";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingAccountNumber } from "../../api/generated/TradingAccountNumber";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingExecutions } from "../../api/generated/TradingExecutions";
import type { TradingOpenOrders } from "../../api/generated/TradingOpenOrders";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import type { MarginPolicy } from "../../api/generated/MarginPolicy";
import type { OrdersMargin } from "../../api/generated/OrdersMargin";
import { getJson, putJson, sendJson } from "../../api/http";
import type { Broker } from "../../api/generated/Broker";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { type AcceptedCancelInput, batchCommandId, type CancelBatchResult, type CancelBatchWatch, type CancelPricesInput, goneAmong, type PlaceHandOver } from "../../gateway/orders";
import { gatewayRuntime } from "../../gateway/start";
import { capabilitiesOf } from "../../gateway/order/orderCapabilities";

const ORDER_HEADERS = { "X-Vally-Order": "1" };
const COMMANDS = "/api/trading/commands";

const accountQuery = (account: string | null, lead = "?"): string => (account === null ? "" : `${lead}account=${encodeURIComponent(account)}`);

const write = <T>(path: string, body: unknown): Promise<T> => sendJson<T>("POST", path, JSON.stringify(body), { headers: ORDER_HEADERS });

const gateway = () => gatewayRuntime()?.orders ?? null;

export const accountCapabilities = (account: string | null, broker: Broker): TradingCapabilities => (account === null ? null : gateway()?.capabilitiesOf(account)) ?? capabilitiesOf(broker);

export const placeOrder = (input: OrderPlaceInput, handOver?: PlaceHandOver) => gateway()?.place(input, handOver) ?? write<OrderCommand>(`${COMMANDS}/place`, input);
export const modifyOrder = (input: OrderModifyInput) => gateway()?.modify(input) ?? write<OrderCommand>(`${COMMANDS}/modify`, input);
export const cancelOrder = (input: OrderCancelInput) => gateway()?.cancel(input) ?? write<OrderCommand>(`${COMMANDS}/cancel`, input);

const openOrderNos = (account: string | null) => async (): Promise<ReadonlySet<string>> => new Set((await fetchOpenOrders(account)).orders.map((order) => order.orderNo));

const withFinishedOrders = async (result: OrderCommands, account: string | null): Promise<CancelBatchResult> => ({ ...result, alreadyDone: await goneAmong(result.commands, openOrderNos(account)) });

export async function cancelOrdersAtPrice(input: OrderCancelBatchInput): Promise<CancelBatchResult> {
  return withFinishedOrders(await write<OrderCommands>(`${COMMANDS}/cancel-batch`, input), input.account ?? null);
}

export type CancelRoute =
  | { readonly kind: "engine"; readonly cancelPrices: (input: CancelPricesInput, watch: CancelBatchWatch) => Promise<CancelBatchResult> }
  | { readonly kind: "server" };

export function cancelRoute(): CancelRoute {
  const orders = gateway();
  return orders === null ? { kind: "server" } : { kind: "engine", cancelPrices: (input, watch) => orders.cancelBatch(input, watch) };
}

export async function cancelAccepted(input: AcceptedCancelInput): Promise<CancelBatchResult> {
  const orders = gateway();
  if (orders !== null) return orders.cancelAccepted(input);
  const command = await cancelOrder({ ...(input.account === undefined ? {} : { account: input.account }), commandId: await batchCommandId(input.batchId, input.orderNo), orderNo: input.orderNo });
  return withFinishedOrders({ accountRef: command.accountRef, blocked: false, commands: [command] }, input.account ?? null);
}
export const reconcileOrders = (account: string | null) => gateway()?.reconcile(account) ?? write<OrderReconciliation>(`${COMMANDS}/reconcile${accountQuery(account)}`, {});

export const fetchOpenOrders = (account: string | null, signal?: AbortSignal) => gateway()?.openOrders(account) ?? getJson<TradingOpenOrders>(`/api/trading/open-orders${accountQuery(account)}`, signal);
export const fetchCommands = (account: string | null, signal?: AbortSignal) => gateway()?.commands(account) ?? getJson<OrderCommands>(`${COMMANDS}${accountQuery(account)}`, signal);
export const fetchOrderable = (account: string | null, code: string, side: OrderSide, price: number, signal?: AbortSignal) =>
  gateway()?.orderable(account, code, side, price) ?? getJson<TradingOrderable>(`/api/trading/orderable?code=${encodeURIComponent(code)}&side=${side}&price=${price}${accountQuery(account, "&")}`, signal);
export const fetchBalance = (account: string | null, signal?: AbortSignal) => gateway()?.balance(account) ?? getJson<TradingBalance>(`/api/trading/balance${accountQuery(account)}`, signal);
export const fetchExecutions = (account: string | null, signal?: AbortSignal) => gateway()?.executions(account) ?? getJson<TradingExecutions>(`/api/trading/executions${accountQuery(account)}`, signal);
export const fetchAccountNumber = (account: string | null, signal?: AbortSignal) => gateway()?.accountNumber(account) ?? getJson<TradingAccountNumber>(`/api/trading/account-number${accountQuery(account)}`, signal);

export const putMarginPolicy = (policy: MarginPolicy, account: string | null) =>
  gateway()?.setMarginPolicy(policy, account) ?? putJson<OrdersMargin>("/api/system/orders/margin", account === null ? { policy } : { policy, account });
