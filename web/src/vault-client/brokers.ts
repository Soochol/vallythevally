import type { Broker } from "../api/generated/contract/Broker";
import { BROKERS_IN_ORDER } from "../vault/brokerKeys";

export function enabledBrokers(): readonly Broker[] {
  return BROKERS_IN_ORDER;
}
