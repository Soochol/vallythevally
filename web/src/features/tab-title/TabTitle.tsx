import { isExpectedQuote } from "../../lib/expectedQuote";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { isIndexCode } from "../../lib/symbol";
import { useStoreValue } from "../../lib/valueStore";
import { unseenAlertTitle } from "../../stores/alertTitle";
import { useCell } from "../../stores/layout";
import { useMockEnvironment } from "../../stores/kiwoomLink";
import { liveQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { pageOfPath } from "../page-rail/pages";
import { useConnectionView } from "../status/ConnectionIndicator";
import { useUnseenFill } from "./useUnseenFill";
import { composeTitle, faviconDotOf, faviconHref, TITLE_REFRESH_MS, type TitleSymbol } from "./title";

const ICON_ATTRIBUTE = "data-tab-title-dot";

function useFaviconDot(dot: ReturnType<typeof faviconDotOf>): void {
  useEffect(() => {
    if (dot === null) return;
    const link = document.createElement("link");
    link.rel = "icon";
    link.type = "image/svg+xml";
    link.href = faviconHref(dot);
    link.setAttribute(ICON_ATTRIBUTE, dot);
    document.head.append(link);
    return () => link.remove();
  }, [dot]);
}

export function TabTitle() {
  const client = useQueryClient();
  const mock = useMockEnvironment();
  const unseenFill = useUnseenFill();
  const unseenAlert = useStoreValue(unseenAlertTitle, (title) => title);
  const tone = useConnectionView().tone;
  const cellId = useSelectionStore((s) => s.activeCell);
  const code = useCell(cellId).symbol;
  const showsSymbol = useRef(pageOfPath(window.location.pathname) === "workspace").current;

  useFaviconDot(faviconDotOf(tone, unseenFill));

  useEffect(() => {
    const base = document.title;
    const symbolOf = (): TitleSymbol | null => {
      const name = showsSymbol ? client.getQueryData<SymbolInfo>(["symbol", code])?.name : undefined;
      if (name === undefined) return null;
      const quote = liveQuoteOf(quoteBook.get(code));
      return { name, quote: quote === undefined ? null : { price: quote.price, changeRate: quote.changeRate, isIndex: isIndexCode(code), expected: isExpectedQuote(quote) } };
    };
    const apply = () => {
      const next = composeTitle({ base, mock, unseenFill, unseenAlert, symbol: symbolOf() });
      if (document.title !== next) document.title = next;
    };
    apply();
    const timer = setInterval(apply, TITLE_REFRESH_MS);
    return () => {
      clearInterval(timer);
      document.title = base;
    };
  }, [client, code, mock, showsSymbol, unseenAlert, unseenFill]);

  return null;
}
