import type { Broker } from "../api/generated/contract/Broker";

export interface BrokerName {
  readonly name: string;
  readonly shortName: string;
  readonly keyLabelPrefix: string;
}

export const BROKER_NAMES: Record<Broker, BrokerName> = {
  kiwoom: { name: "키움증권", shortName: "키움", keyLabelPrefix: "키움" },
  kis: { name: "한국투자증권", shortName: "한국투자", keyLabelPrefix: "한투" },
  toss: { name: "토스증권", shortName: "토스", keyLabelPrefix: "토스" },
};
