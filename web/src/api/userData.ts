import type { Layout } from "./generated/Layout";
import type { LayoutSummary } from "./generated/LayoutSummary";
import type { Quote } from "./generated/Quote";
import type { SymbolCode } from "./generated/SymbolCode";
import type { SymbolDaySummary } from "./generated/SymbolDaySummary";
import type { UnixSeconds } from "./generated/UnixSeconds";
import type { Venue } from "./generated/Venue";
import type { Watchlists } from "./generated/Watchlists";
import { fetchBarsPage } from "./bars";
import { getJson } from "./http";

export const QUOTES_MAX_SYMBOLS = 200;

export const layoutPath = (id: string) => `/api/layouts/${encodeURIComponent(id)}`;
export const UI_STATE_PATH = "/api/ui-state";
export const WATCHLISTS_PATH = "/api/watchlists";

export const fetchLayouts = (signal?: AbortSignal) => getJson<LayoutSummary[]>("/api/layouts", signal);
export const fetchLayout = (id: string, signal?: AbortSignal) => getJson<Layout>(layoutPath(id), signal);
export async function fetchOtherLayoutWindows(excludeLayoutId: string, signal?: AbortSignal) {
  const layouts = await fetchLayouts(signal);
  const others = await Promise.all(layouts.filter((layout) => layout.id !== excludeLayoutId).map((layout) => fetchLayout(layout.id, signal)));
  return others.flatMap((layout) => layout.windows);
}
export const fetchUiState = (signal?: AbortSignal) => getJson<unknown>(UI_STATE_PATH, signal);
export const fetchWatchlists = (signal?: AbortSignal) => getJson<Watchlists>(WATCHLISTS_PATH, signal);

export interface QuotePage {
  readonly symbols: readonly SymbolCode[];
  readonly quotes: Promise<Quote[]>;
}

export function fetchQuotePages(symbols: readonly SymbolCode[], venue: Venue, signal?: AbortSignal): QuotePage[] {
  const pages: QuotePage[] = [];
  for (let i = 0; i < symbols.length; i += QUOTES_MAX_SYMBOLS) {
    const chunk = symbols.slice(i, i + QUOTES_MAX_SYMBOLS);
    pages.push({ symbols: chunk, quotes: getJson<Quote[]>(`/api/quotes?symbols=${chunk.map(encodeURIComponent).join(",")}&venue=${venue}`, signal) });
  }
  return pages;
}

export async function fetchQuotes(symbols: readonly SymbolCode[], venue: Venue, signal?: AbortSignal): Promise<Quote[]> {
  const pages = await Promise.all(fetchQuotePages(symbols, venue, signal).map((page) => page.quotes));
  return pages.flat();
}

export const DAY_SUMMARY_REFRESH_MS = 5000;

export const daySummaryQueryKey = (code: SymbolCode, venue: Venue) => ["day-summary", code, venue] as const;

export const daySummaryQuery = (code: SymbolCode, venue: Venue) => ({
  queryKey: daySummaryQueryKey(code, venue),
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchDaySummary(code, venue, signal),
  refetchInterval: DAY_SUMMARY_REFRESH_MS,
  staleTime: 0,
  retry: false,
});

export const fetchDaySummary = (code: SymbolCode, venue: Venue, signal?: AbortSignal) =>
  getJson<SymbolDaySummary>(`/api/symbols/${encodeURIComponent(code)}/day-summary?venue=${venue}`, signal);

export const VI_RETRY_MS = 30_000;

export const krxDayOpenQuery = (code: SymbolCode, kstDate: string) => ({
  queryKey: ["vi-krx-day-open", code, kstDate] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchDaySummary(code, "krx", signal),
  staleTime: Infinity,
  retry: false,
  refetchInterval: (query: { state: { data?: SymbolDaySummary } }) => (query.state.data?.open == null ? VI_RETRY_MS : false as const),
});

export const krxReleaseBarsQuery = (code: SymbolCode, releasedAt: UnixSeconds) => ({
  queryKey: ["vi-krx-release-bars", code, releasedAt] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchBarsPage({ symbol: code, venue: "krx", period: "1m" }, signal),
  staleTime: Infinity,
  retry: false,
});
