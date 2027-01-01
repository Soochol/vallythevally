import type { Broker } from "../../api/generated/Broker";
import { useMemo } from "react";
import { ordersRuntime } from "../../orders/start";
import { accountNeedsReconnect, useKeyPresenceStore } from "../../stores/keyPresence";
import { useKiwoomOnlyLink } from "../../stores/kiwoomLink";
import { useOrderKeyMissing } from "./KeyGate";
import { useOrderWindowAccount } from "./useOrderAccount";
import { orderAccessOf } from "./useOrderData";

export interface ReadableOrderAccount {
  readonly ref: string;
  readonly broker: Broker;
}

export function useReadableOrderAccount(active: boolean): ReadableOrderAccount | null {
  const choice = useOrderWindowAccount();
  const link = useKiwoomOnlyLink();
  const keyMissing = useOrderKeyMissing();
  const ref = choice.current?.ref ?? null;
  const broker = choice.current?.broker ?? null;
  const needsReconnect = useKeyPresenceStore((state) => accountNeedsReconnect(state, ref));
  const readable = active && !keyMissing && ordersRuntime() !== null && orderAccessOf(choice, link, undefined, needsReconnect).open;
  return useMemo(() => (readable && ref !== null && broker !== null ? { ref, broker } : null), [readable, ref, broker]);
}
