import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { isExpectedQuote } from "../../lib/expectedQuote";
import { liveQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";

const BOARD_CATCH_UP_SECONDS = 10;

export const PriceTableTimeContext = createContext<UnixSeconds | null>(null);

function quoteAheadOfBoard(code: SymbolCode, priceTableTime: UnixSeconds | null): Quote | undefined {
  const quote = liveQuoteOf(quoteBook.get(code));
  if (quote === undefined || priceTableTime === null || isExpectedQuote(quote)) return quote;
  return quote.source === "realtime" && quote.t >= priceTableTime - BOARD_CATCH_UP_SECONDS ? quote : undefined;
}

export function useQuoteAheadOfBoard(): (code: SymbolCode) => Quote | undefined {
  const priceTableTime = useContext(PriceTableTimeContext);
  return useMemo(() => (code) => quoteAheadOfBoard(code, priceTableTime), [priceTableTime]);
}

export function useLiveQuote(code: SymbolCode): Quote | undefined {
  const quoteOf = useQuoteAheadOfBoard();
  const subscribe = useMemo(() => (listener: () => void) => quoteBook.subscribe(code, listener), [code]);
  return useSyncExternalStore(subscribe, () => quoteOf(code));
}
