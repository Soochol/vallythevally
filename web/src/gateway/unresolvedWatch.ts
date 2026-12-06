import type { OrderAuditResultRequest } from "../api/generated/contract/OrderAuditResultRequest";
import type { OrderIntentOpenList } from "../api/generated/contract/OrderIntentOpenList";
import type { OrderUnresolvedList } from "../api/generated/contract/OrderUnresolvedList";
import { noteOfCommand, type UnresolvedListEntry, useUnresolvedStore } from "../features/order/unresolved";
import type { EngineOrderEvent } from "../vault/engine/types";

export type OpenOrdersPayload = OrderIntentOpenList | OrderUnresolvedList | { readonly orders: readonly UnresolvedListEntry[] };

export interface UnresolvedWatchDeps {
  readonly events: (handler: (event: EngineOrderEvent) => void) => () => void;
  readonly fetchList: () => Promise<OpenOrdersPayload | null>;
}

export interface UnresolvedWatch {
  refresh(): Promise<void>;
  stop(): void;
}

export function watchUnresolved(deps: UnresolvedWatchDeps): UnresolvedWatch {
  const store = useUnresolvedStore;
  let reading: Promise<void> | null = null;
  const refresh = (): Promise<void> => {
    reading ??= deps
      .fetchList()
      .then((list) => {
        if (list !== null) store.getState().merge(list.orders);
      })
      .catch(() => undefined)
      .finally(() => {
        reading = null;
      });
    return reading;
  };
  const stop = deps.events((event) => {
    switch (event.type) {
      case "order_unresolved":
        if (event.command !== undefined) {
          const note = noteOfCommand(event.key, event.command);
          if (note !== null) store.getState().note(note);
          return;
        }
        if (store.getState().lines[event.key] === undefined) void refresh();
        return;
      case "order_manual":
        store.getState().manual(event.key);
        return;
      case "order_outside_engine":
        store.getState().outside(event.key);
        return;
      case "order_resolved":
        store.getState().resolved(event.key, event.orderNo, event.by);
        return;
      case "order_cleared":
        store.getState().cleared(event.key);
        return;
      case "order_result": {
        if (event.outcome.status === "ok") {
          const orderNo = event.outcome.reply.type === "order_accepted" ? event.outcome.reply.orderNo : null;
          store.getState().resolved(event.key, orderNo, "probe");
          return;
        }
        if (event.outcome.error.code === "unknown" && event.outcome.error.manualActionRequired) return;
        store.getState().resolved(event.key, null, "probe");
        return;
      }
    }
  });
  void refresh();
  return { refresh, stop };
}

export async function fetchUnresolvedList(fetchJson: (path: string) => Promise<{ readonly ok: boolean; json(): Promise<unknown> }>): Promise<OrderIntentOpenList | null> {
  try {
    const response = await fetchJson("/v1/orders/unresolved");
    return response.ok ? ((await response.json()) as OrderIntentOpenList) : null;
  } catch {
    return null;
  }
}

export async function postOrderResult(
  request: OrderAuditResultRequest,
  fetchApi: typeof fetch = fetch,
  bind?: () => Promise<void>,
): Promise<boolean> {
  const send = () =>
    fetchApi("/v1/orders/result", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(request),
    });
  const codeOf = async (response: Response): Promise<unknown> => ((await response.clone().json().catch(() => null)) as { code?: unknown } | null)?.code;
  try {
    let response = await send();
    if ((response.status === 401 || response.status === 403 || response.status === 409) && bind && (await codeOf(response)) === "device_key_required") {
      await bind();
      response = await send();
    }
    if (response.status === 204 || response.status === 200 || response.status === 404) return true;
    return response.status === 409 && (await codeOf(response)) === "result_conflict";
  } catch {
    return false;
  }
}
