import { useEffect, useRef } from "react";
import type { AccountUpdate } from "../api/generated/contract/AccountUpdate";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { targetOf } from "./orders";
import { installedEngineCaller } from "./transport";

export function useAccountUpdates(account: string | null, onUpdate: (update: AccountUpdate) => void): void {
  const latest = useRef(onUpdate);
  latest.current = onUpdate;
  const target = account === null ? null : targetOf(account);
  const engineKnows = useKeyPresenceStore((state) => target !== null && state.keys.some((key) => key.broker === target.broker && key.account === target.brokerAccount));
  useEffect(() => {
    if (!target || !engineKnows) return;
    const engine = installedEngineCaller();
    if (!engine?.knows(target)) return;
    return engine.watch(target, (update) => latest.current(update));
  }, [account, engineKnows]);
}
