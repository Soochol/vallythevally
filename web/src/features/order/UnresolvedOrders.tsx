import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { readDirectEnabled } from "../../feed/direct/config";
import { targetOf } from "../../orders/orders";
import { ordersRuntime } from "../../orders/start";
import { installedEngineCaller } from "../../orders/transport";
import { accountSignatureOf, useKeyPresenceStore } from "../../stores/keyPresence";
import { fetchExecutions, fetchOpenOrders } from "./orderApi";
import { refreshOrderQueries } from "./orderRefresh";
import { ORDER_QUERY_KEY } from "./useOrderWrites";
import { holdsOrders, linesOf, type UnresolvedLine, useUnresolvedStore } from "../../orders/order/unresolved";
import { type OrderCandidate, UnresolvedOrderRow } from "./UnresolvedOrderRow";

async function candidatesOf(accountRef: string, line: UnresolvedLine): Promise<readonly OrderCandidate[]> {
  const [open, fills] = await Promise.all([fetchOpenOrders(accountRef), fetchExecutions(accountRef)]);
  const found = new Map<string, OrderCandidate>();
  for (const order of open.orders) if (order.code === line.symbol && order.side === line.side) found.set(order.orderNo, { orderNo: order.orderNo, quantity: order.quantity, price: order.price, filled: false });
  for (const fill of fills.executions) if (fill.code === line.symbol && fill.side === line.side && !found.has(fill.orderNo)) found.set(fill.orderNo, { orderNo: fill.orderNo, quantity: fill.quantity, price: fill.price, filled: true });
  return [...found.values()];
}

export function useEngineRoute(accountRef: string | null): boolean {
  const signature = useKeyPresenceStore(accountSignatureOf);
  return useMemo(() => {
    const target = accountRef === null ? null : targetOf(accountRef);
    return target !== null && readDirectEnabled() && (installedEngineCaller()?.knows(target) ?? false);
  }, [accountRef, signature]);
}

export function useEngineHold(accountRef: string | null): boolean {
  return useUnresolvedStore((state) => accountRef !== null && holdsOrders(state, accountRef));
}

export function UnresolvedOrders({ accountRef }: { readonly accountRef: string | null }) {
  const ledger = useUnresolvedStore((state) => state.ledger);
  const views = useUnresolvedStore((state) => state.views);
  const engineUp = useUnresolvedStore((state) => state.engineUp);
  const firstSeen = useUnresolvedStore((state) => state.firstSeen);
  const closed = useUnresolvedStore((state) => state.closed);
  const nowMs = useUnresolvedStore((state) => state.nowMs);
  const dismiss = useUnresolvedStore((state) => state.dismiss);
  const client = useQueryClient();
  const lines = useMemo(() => (accountRef === null ? [] : linesOf({ ledger, views, engineUp, firstSeen, closed, nowMs }, accountRef)), [ledger, views, engineUp, firstSeen, closed, nowMs, accountRef]);
  const settledSignature = lines.filter((line) => line.stage === "resolved").map((line) => line.key).join(",");
  const lastSettled = useRef(settledSignature);
  useEffect(() => {
    if (lastSettled.current === settledSignature) return;
    lastSettled.current = settledSignature;
    if (settledSignature !== "") refreshOrderQueries(client, ORDER_QUERY_KEY);
  }, [settledSignature, client]);
  if (accountRef === null || lines.length === 0) return null;
  return (
    <ul className="od-unresolved" data-private="omit" aria-label="결과를 확인하는 주문" data-testid="unresolved-orders">
      {lines.map((line) => (
        <UnresolvedOrderRow
          key={line.key}
          line={line}
          candidates={() => candidatesOf(accountRef, line)}
          onResolve={(key, orderNo) => ordersRuntime()?.orders.resolveUnresolved(key, orderNo) ?? Promise.resolve(false)}
          onResolveOutside={(key) => ordersRuntime()?.orders.resolveOutside(key) ?? Promise.resolve(false)}
          onDismiss={dismiss}
        />
      ))}
    </ul>
  );
}
