import { useSyncExternalStore } from "react";
import type { BrokerSessionState } from "../../api/generated/contract/BrokerSessionState";
import type { OrdersLink } from "../../orders/protocol";
import { ordersRuntime } from "../../orders/start";

interface GatewayStatus {
  readonly link: OrdersLink;
  readonly sessions: Readonly<Record<string, BrokerSessionState>>;
}

const listeners = new Set<() => void>();
let status: GatewayStatus = { link: "closed", sessions: {} };
let stop: (() => void) | null = null;

function begin(): void {
  const runtime = ordersRuntime();
  if (runtime === null) return;
  const stopLink = runtime.client.watchLink((view) => {
    status = { ...status, link: view.link };
    for (const notify of [...listeners]) notify();
  });
  const stopEvents = runtime.client.watchEvents((event) => {
    if (event.type !== "session") return;
    status = { ...status, sessions: { ...status.sessions, [event.broker]: event.state } };
    for (const notify of [...listeners]) notify();
  });
  stop = () => {
    stopLink();
    stopEvents();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (stop === null) begin();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stop !== null) {
      stop();
      stop = null;
    }
  };
}

export const useGatewayStatus = (): GatewayStatus => useSyncExternalStore(subscribe, () => status, () => status);
