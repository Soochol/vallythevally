import type { OrderUnresolvedList } from "../api/generated/contract/OrderUnresolvedList";
import { useUnresolvedStore } from "../features/order/unresolved";
import type { EngineOrderEvent } from "../vault/engine/types";

export interface UnresolvedWatchDeps {
  readonly events: (handler: (event: EngineOrderEvent) => void) => () => void;
  readonly fetchList: () => Promise<OrderUnresolvedList | null>;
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
        if (store.getState().lines[event.key] === undefined) void refresh();
        return;
      case "order_manual":
        store.getState().manual(event.key);
        return;
      case "order_resolved":
        store.getState().resolved(event.key, event.orderNo, event.by);
        return;
    }
  });
  void refresh();
  return { refresh, stop };
}

export async function fetchUnresolvedList(fetchJson: (path: string) => Promise<{ readonly ok: boolean; json(): Promise<unknown> }>): Promise<OrderUnresolvedList | null> {
  try {
    const response = await fetchJson("/v1/orders/unresolved");
    return response.ok ? ((await response.json()) as OrderUnresolvedList) : null;
  } catch {
    return null;
  }
}
