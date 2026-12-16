import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { WatchQuote } from "./quoteBook";
import { quoteBook } from "./realtime";

export function useWatchQuote(code: SymbolCode): WatchQuote {
  const subscribe = useCallback((listener: () => void) => quoteBook.subscribe(code, listener), [code]);
  return useSyncExternalStore(subscribe, () => quoteBook.get(code), () => quoteBook.get(code));
}

function readWatchQuotes(codes: readonly SymbolCode[], previous: ReadonlyMap<SymbolCode, WatchQuote>): ReadonlyMap<SymbolCode, WatchQuote> {
  let unchanged = previous.size === codes.length;
  if (unchanged) {
    for (const code of codes) {
      if (previous.get(code) !== quoteBook.get(code)) {
        unchanged = false;
        break;
      }
    }
  }
  if (unchanged) return previous;
  const next = new Map<SymbolCode, WatchQuote>();
  for (const code of codes) next.set(code, quoteBook.get(code));
  return next;
}

export function useWatchQuotes(codes: readonly SymbolCode[]): ReadonlyMap<SymbolCode, WatchQuote> {
  const codesKey = codes.join("\0");
  const stableCodes = useMemo(() => (codesKey === "" ? [] : codesKey.split("\0")), [codesKey]);
  const cacheRef = useRef<ReadonlyMap<SymbolCode, WatchQuote>>(new Map());
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubs = stableCodes.map((code) => quoteBook.subscribe(code, listener));
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [stableCodes],
  );
  const getSnapshot = useCallback(() => {
    cacheRef.current = readWatchQuotes(stableCodes, cacheRef.current);
    return cacheRef.current;
  }, [stableCodes]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
