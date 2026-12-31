import { useCallback, useRef, useSyncExternalStore } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isExpectedQuote } from "../../lib/expectedQuote";
import { direction } from "../../lib/format";
import { quoteBook } from "../../stores/realtime";
import type { ChangeDirection } from "../list/listRow";
import { useBookOpeningQuotes } from "./useOpeningQuote";

export interface GroupSummary {
  readonly count: number;
  readonly avgChangeRate: number | null;
  readonly direction: ChangeDirection;
  readonly expected: boolean;
}

export function summarizeGroup(
  codes: readonly SymbolCode[],
  quoteOf: (code: SymbolCode) => Quote | undefined,
): GroupSummary {
  let sum = 0;
  let valid = 0;
  let expected = false;
  for (const code of codes) {
    const quote = quoteOf(code);
    if (quote !== undefined && Number.isFinite(quote.changeRate)) {
      sum += quote.changeRate;
      valid += 1;
      expected ||= isExpectedQuote(quote);
    }
  }
  if (valid === 0) {
    return { count: codes.length, avgChangeRate: null, direction: "flat", expected };
  }
  const avg = sum / valid;
  return { count: codes.length, avgChangeRate: avg, direction: direction(avg), expected };
}

export function useGroupSummary(codes: readonly SymbolCode[]): GroupSummary {
  const cachedRef = useRef<GroupSummary>({ count: codes.length, avgChangeRate: null, direction: "flat", expected: false });
  const quoteOf = useBookOpeningQuotes(codes);
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubs = codes.map((code) => quoteBook.subscribe(code, listener));
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [codes],
  );

  const getSnapshot = useCallback((): GroupSummary => {
    const next = summarizeGroup(codes, quoteOf);
    const prev = cachedRef.current;
    if (
      prev.count === next.count &&
      prev.avgChangeRate === next.avgChangeRate &&
      prev.direction === next.direction &&
      prev.expected === next.expected
    ) {
      return prev;
    }
    cachedRef.current = next;
    return next;
  }, [codes, quoteOf]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
