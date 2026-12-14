import { useEffect, useRef } from "react";
import type { AccountUpdate } from "../api/generated/contract/AccountUpdate";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { targetOf } from "./orders";
import { gatewayRuntime } from "./start";
import { installedEngineCaller } from "./transport";

export function useGatewayAccountUpdates(account: string | null, onUpdate: (update?: AccountUpdate) => void): void {
  const latest = useRef(onUpdate);
  latest.current = onUpdate;
  const target = account === null ? null : targetOf(account);
  const engineKnows = useKeyPresenceStore((state) => target !== null && state.keys.some((key) => key.broker === target.broker && key.account === target.brokerAccount));
  useEffect(() => {
    const runtime = gatewayRuntime();
    if (!runtime || !target) return;
    const engine = engineKnows ? installedEngineCaller() : null;
    if (engine?.knows(target)) return engine.watch(target, (update) => latest.current(update));
    return runtime.client.watch(target, () => latest.current());
  }, [account, engineKnows]);
}
