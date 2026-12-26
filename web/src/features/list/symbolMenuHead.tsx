import { useCallback, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { liveTradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import type { MenuFrame } from "../menu/Menu";
import { DIRECTION_TEXT } from "./listRow";
import { SymbolMark } from "./SymbolMark";

function SymbolMenuQuote({ code }: { readonly code: SymbolCode }) {
  const subscribe = useCallback((listener: () => void) => quoteBook.subscribe(code, listener), [code]);
  const quote = useSyncExternalStore(subscribe, () => liveTradedQuoteOf(quoteBook.get(code)));
  if (quote === undefined) return code;
  return <span className={DIRECTION_TEXT[direction(quote.changeRate)]}>{formatPrice(quote.price, isIndexCode(code))} {formatPercent(quote.changeRate)}</span>;
}

export const symbolMenuHead = (code: SymbolCode, name: string): MenuFrame => ({
  title: <span className="flex min-w-0 items-center gap-2"><SymbolMark code={code} name={name} size="option" /><span className="truncate">{name}</span></span>,
  aside: <SymbolMenuQuote code={code} />,
});
