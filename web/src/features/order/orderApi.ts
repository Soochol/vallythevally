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
import { ApiRequestError, getJson, putJson, sendJson } from "../../api/http";
import { gatewayRuntime } from "../../gateway/start";

const ORDER_HEADERS = { "X-Vally-Order": "1" };
const COMMANDS = "/api/trading/commands";

const accountQuery = (account: string | null, lead = "?"): string => (account === null ? "" : `${lead}account=${encodeURIComponent(account)}`);

const write = <T>(path: string, body: unknown): Promise<T> => sendJson<T>("POST", path, JSON.stringify(body), { headers: ORDER_HEADERS });

const gateway = () => gatewayRuntime()?.orders ?? null;

export const GATEWAY_NO_ORDERABLE_TEXT = "게이트웨이 연결에서는 주문 가능 금액을 조회하지 않습니다";
export const GATEWAY_NO_MARGIN_TEXT = "게이트웨이 연결에서는 미수 정책을 바꾸지 않습니다";

export const placeOrder = (input: OrderPlaceInput) => gateway()?.place(input) ?? write<OrderCommand>(`${COMMANDS}/place`, input);
export const modifyOrder = (input: OrderModifyInput) => gateway()?.modify(input) ?? write<OrderCommand>(`${COMMANDS}/modify`, input);
export const cancelOrder = (input: OrderCancelInput) => gateway()?.cancel(input) ?? write<OrderCommand>(`${COMMANDS}/cancel`, input);
export const cancelOrdersAtPrice = (input: OrderCancelBatchInput) => gateway()?.cancelBatch(input) ?? write<OrderCommands>(`${COMMANDS}/cancel-batch`, input);
export const reconcileOrders = (account: string | null) => gateway()?.reconcile(account) ?? write<OrderReconciliation>(`${COMMANDS}/reconcile${accountQuery(account)}`, {});

export const fetchOpenOrders = (account: string | null, signal?: AbortSignal) => gateway()?.openOrders(account) ?? getJson<TradingOpenOrders>(`/api/trading/open-orders${accountQuery(account)}`, signal);
export const fetchCommands = (account: string | null, signal?: AbortSignal) => gateway()?.commands(account) ?? getJson<OrderCommands>(`${COMMANDS}${accountQuery(account)}`, signal);
export const fetchOrderable = (account: string | null, code: string, side: OrderSide, price: number, signal?: AbortSignal) =>
  gateway() ? Promise.reject(new ApiRequestError("not_prepared", GATEWAY_NO_ORDERABLE_TEXT, { reason: "unsupported" })) : getJson<TradingOrderable>(`/api/trading/orderable?code=${encodeURIComponent(code)}&side=${side}&price=${price}${accountQuery(account, "&")}`, signal);
export const fetchBalance = (account: string | null, signal?: AbortSignal) => gateway()?.balance(account) ?? getJson<TradingBalance>(`/api/trading/balance${accountQuery(account)}`, signal);
export const fetchExecutions = (account: string | null, signal?: AbortSignal) => gateway()?.executions(account) ?? getJson<TradingExecutions>(`/api/trading/executions${accountQuery(account)}`, signal);
export const fetchAccountNumber = (account: string | null, signal?: AbortSignal) => gateway()?.accountNumber(account) ?? getJson<TradingAccountNumber>(`/api/trading/account-number${accountQuery(account)}`, signal);

export const putMarginPolicy = (policy: MarginPolicy, account: string | null) =>
  gateway() ? Promise.reject(new ApiRequestError("not_prepared", GATEWAY_NO_MARGIN_TEXT, { reason: "unsupported" })) : putJson<OrdersMargin>("/api/system/orders/margin", account === null ? { policy } : { policy, account });
