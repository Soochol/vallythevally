import type { AutoOrderList } from "./generated/AutoOrderList";
import type { AutoOrderMasterInput } from "./generated/AutoOrderMasterInput";
import type { AutoOrderMasterState } from "./generated/AutoOrderMasterState";
import type { AutoOrderRule } from "./generated/AutoOrderRule";
import type { AutoOrderUpsertInput } from "./generated/AutoOrderUpsertInput";
import { getJson, putJson, sendJson, sendNoContent } from "./http";

const ORDER_HEADERS = { "X-Vally-Order": "1" };

export const fetchAutoOrders = (): Promise<AutoOrderList> => getJson<AutoOrderList>("/api/trading/auto-orders");

export const createAutoOrder = (input: AutoOrderUpsertInput): Promise<AutoOrderRule> =>
  sendJson<AutoOrderRule>("POST", "/api/trading/auto-orders", JSON.stringify(input), { headers: ORDER_HEADERS });

export const updateAutoOrder = (id: string, input: AutoOrderUpsertInput): Promise<AutoOrderRule> =>
  putJson<AutoOrderRule>(`/api/trading/auto-orders/${encodeURIComponent(id)}`, input, { headers: ORDER_HEADERS });

export const deleteAutoOrder = (id: string): Promise<void> =>
  sendNoContent("DELETE", `/api/trading/auto-orders/${encodeURIComponent(id)}`, "{}", { headers: ORDER_HEADERS });

export const setAutoOrdersMaster = (input: AutoOrderMasterInput): Promise<AutoOrderMasterState> =>
  putJson<AutoOrderMasterState>("/api/trading/auto-orders/master", input, { headers: ORDER_HEADERS });
