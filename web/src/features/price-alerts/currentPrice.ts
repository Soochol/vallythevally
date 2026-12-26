import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { liveTradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";

export const currentPriceOf = (code: SymbolCode): number | null => liveTradedQuoteOf(quoteBook.get(code))?.price ?? null;

export function useCurrentPrice(code: SymbolCode | null): number | null {
  const subscribe = useCallback((listener: () => void) => (code === null ? () => {} : quoteBook.subscribe(code, listener)), [code]);
  return useSyncExternalStore(subscribe, () => (code === null ? null : currentPriceOf(code)));
}

export function useQuotesOf(codes: readonly SymbolCode[]): void {
  const key = [...new Set(codes)].sort().join();
  useEffect(() => (key === "" ? undefined : quoteBook.lease(key.split(","))), [key]);
}
