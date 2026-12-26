import { ACCOUNT_SYMBOL_QUOTA } from "../../feed/hub";
import { useIsVisitor } from "../../stores/persist";
import { useRelayLimitsStore } from "../../stores/relayLimits";

export function useRelaySymbolLimit(): number | null {
  const visitor = useIsVisitor();
  const visitorSymbols = useRelayLimitsStore((state) => state.visitorSymbols);
  return visitor ? visitorSymbols : ACCOUNT_SYMBOL_QUOTA;
}
