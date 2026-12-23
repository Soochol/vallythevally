import { vi } from "vitest";
import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WatchQuote } from "../stores/quoteBook";
import { quoteBook } from "../stores/realtime";

export function stubQuoteBook() {
  const rows = new Map<SymbolCode, WatchQuote>();
  const listeners = new Map<SymbolCode, Set<() => void>>();
  const empty: WatchQuote = { quote: undefined, limited: false, stale: false };
  vi.spyOn(quoteBook, "get").mockImplementation((code) => rows.get(code) ?? empty);
  vi.spyOn(quoteBook, "subscribe").mockImplementation((code, listener) => {
    const set = listeners.get(code) ?? new Set();
    listeners.set(code, set.add(listener));
    return () => void set.delete(listener);
  });
  return {
    set(code: SymbolCode, source: Quote["source"], changeRate: number) {
      rows.set(code, {
        quote: { symbol: code, price: 215_000, change: 5_000, changeRate, volume: 100, t: 1_710_000_000, source, venue: "combined" },
        limited: false,
        stale: false,
      });
      for (const listener of listeners.get(code) ?? []) listener();
    },
  };
}
