import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import { sameBrokerAccount } from "../vault/brokerKeys";
import type { AccumulateHost } from "../vault/engine/accumulateHook";

export type KeyAvailability = "ready" | "pending" | "unavailable";

export type KeyAvailabilitySource = Pick<AccumulateHost, "keys" | "accountOf" | "isKeyOwned" | "isKeyOwnershipPending" | "isKeyAccountPending" | "isOrderSwitchReady" | "orderSwitchOn">;

export function keyAvailability(host: KeyAvailabilitySource, target: BrokerAccountRef): KeyAvailability {
  if (!host.isOrderSwitchReady()) return "pending";
  if (!host.orderSwitchOn()) return "unavailable";
  let targetPending = false;
  let targetRefused = false;
  let unknownPending = false;
  for (const key of host.keys()) {
    if (key.disabled || key.broker !== target.broker) continue;
    const account = host.accountOf(key.id);
    if (account === null) {
      if (host.isKeyOwnershipPending(key.id) || host.isKeyAccountPending(key.id)) unknownPending = true;
      continue;
    }
    if (!sameBrokerAccount(account, target.brokerAccount)) continue;
    if (host.isKeyOwned(key.id)) return "ready";
    if (host.isKeyOwnershipPending(key.id)) targetPending = true;
    else targetRefused = true;
  }
  if (targetPending) return "pending";
  if (targetRefused) return "unavailable";
  return unknownPending ? "pending" : "unavailable";
}
