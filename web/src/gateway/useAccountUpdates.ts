import { useEffect, useRef } from "react";
import { targetOf } from "./orders";
import { gatewayRuntime } from "./start";

export function useGatewayAccountUpdates(account: string | null, onUpdate: () => void): void {
  const latest = useRef(onUpdate);
  latest.current = onUpdate;
  useEffect(() => {
    const runtime = gatewayRuntime();
    const target = account === null ? null : targetOf(account);
    if (!runtime || !target) return;
    return runtime.client.watch(target, () => latest.current());
  }, [account]);
}
