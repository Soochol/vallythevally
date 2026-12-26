import { create } from "zustand";
import type { FeedRejectReason } from "../api/generated/contract/FeedRejectReason";
import type { SymbolCode } from "../api/generated/SymbolCode";

export type RelayLimitReason = "not_collected" | "over_quota";

export function relayLimitReasonOf(reason: FeedRejectReason): RelayLimitReason | null {
  switch (reason) {
    case "not_collected":
      return "not_collected";
    case "subscription_limit":
      return "over_quota";
    case "unknown_symbol":
    case "unsupported_stream":
      return null;
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

interface RelayLimitsState {
  readonly reasons: Readonly<Record<SymbolCode, RelayLimitReason>>;
  readonly visitorSymbols: number | null;
  noteVisitorSymbols(symbols: number): void;
  limit(symbol: SymbolCode, reason: RelayLimitReason): void;
  release(symbol: SymbolCode): void;
}

export const useRelayLimitsStore = create<RelayLimitsState>()((set) => ({
  reasons: {},
  visitorSymbols: null,
  noteVisitorSymbols: (visitorSymbols) => set({ visitorSymbols }),
  limit: (symbol, reason) => set((state) => (state.reasons[symbol] === reason ? state : { reasons: { ...state.reasons, [symbol]: reason } })),
  release: (symbol) =>
    set((state) => {
      if (!(symbol in state.reasons)) return state;
      const { [symbol]: _released, ...rest } = state.reasons;
      return { reasons: rest };
    }),
}));

export const useRelayLimit = (symbol: SymbolCode): RelayLimitReason | null => useRelayLimitsStore((state) => state.reasons[symbol] ?? null);
