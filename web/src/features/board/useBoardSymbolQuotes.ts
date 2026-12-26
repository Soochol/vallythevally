import { shownPriceOf } from "../../lib/expectedQuote";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useSymbolInfos } from "../../api/queries";
import { fetchQuotes } from "../../api/userData";
import { liveOrFetchedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useVenue } from "../../stores/ui";
import { useWatchQuotes } from "../../stores/watchQuote";
import { useWindowVisible } from "../workspace/windowVisibility";

export interface BoardSymbolQuote {
  readonly code: string;
  readonly name: string;
  readonly price: number | null;
  readonly changeRate: number | null;
  readonly expected: boolean;
}

export type QuoteRateTone = "up" | "down" | "flat";

export function quoteRateTone(rate: number | null): QuoteRateTone {
  if (rate === null || rate === 0) return "flat";
  return rate > 0 ? "up" : "down";
}

export function collectUniqueSymbolCodes(symbols: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of symbols) {
    const code = raw.trim().toUpperCase();
    if (code === "" || seen.has(code)) continue;
    seen.add(code);
    result.push(code);
  }
  return result;
}

export function useBoardSymbolQuotes(
  symbols: readonly string[],
  enabled = true,
): ReadonlyMap<string, BoardSymbolQuote> {
  const venue = useVenue();
  const codes = useMemo(() => collectUniqueSymbolCodes(symbols), [symbols]);
  const codesKey = useMemo(() => [...codes].sort().join(","), [codes]);
  const active = enabled && codes.length > 0;

  const infos = useSymbolInfos(codes, { enabled: active });
  const infoByCode = useMemo(() => new Map(infos.map((item) => [item.code, item])), [infos]);

  const quotesQuery = useQuery({
    queryKey: ["board-symbol-quotes", codesKey, venue],
    queryFn: ({ signal }) => fetchQuotes(codes, venue, signal),
    enabled: active,
    staleTime: 30_000,
  });

  const watchQuotes = useWatchQuotes(codes);
  const windowVisible = useWindowVisible();
  useEffect(() => (active && windowVisible ? quoteBook.lease(codesKey.split(","), { tier: "heatmap" }) : undefined), [active, windowVisible, codesKey]);

  return useMemo(() => {
    const fetchedByCode = new Map((quotesQuery.data ?? []).map((item) => [item.symbol, item]));
    const result = new Map<string, BoardSymbolQuote>();
    for (const code of codes) {
      result.set(code, {
        code,
        name: infoByCode.get(code)?.name ?? code,
        ...shownPriceOf(liveOrFetchedQuoteOf(watchQuotes.get(code), fetchedByCode.get(code))),
      });
    }
    return result;
  }, [codes, infoByCode, quotesQuery.data, watchQuotes]);
}
