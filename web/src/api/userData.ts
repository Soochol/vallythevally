import type { FeedTrade } from "./generated/FeedTrade";
import type { Layout } from "./generated/Layout";
import type { LayoutSummary } from "./generated/LayoutSummary";
import type { Quote } from "./generated/Quote";
import type { SymbolCode } from "./generated/SymbolCode";
import type { SymbolDaySummary } from "./generated/SymbolDaySummary";
import type { SymbolKrxClose } from "./generated/SymbolKrxClose";
import type { UnixSeconds } from "./generated/UnixSeconds";
import type { Venue } from "./generated/Venue";
import type { Watchlists } from "./generated/Watchlists";
import { fetchBarsPage } from "./bars";
import { getJson } from "./http";
import { DAY_SECONDS, KST_OFFSET_SECONDS } from "../lib/kst";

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

export const DAY_SUMMARY_DIRECT_REFRESH_MS = 60_000;

const DAY_TAPE_SECONDS_KEPT = 300;

interface TapeSecond {
  last: number;
  high: number;
  low: number;
  volume: number;
  valueWon: number;
}

interface DayTapeState {
  readonly writers: Set<DayTape>;
  readonly seconds: Map<UnixSeconds, TapeSecond>;
}

export interface DayTape {
  add(trades: readonly FeedTrade[]): void;
  close(): void;
}

const dayTapes = new Map<SymbolCode, DayTapeState>();

export function openDirectDayTape(code: SymbolCode): DayTape {
  const state: DayTapeState = dayTapes.get(code) ?? { writers: new Set(), seconds: new Map() };
  dayTapes.set(code, state);
  const tape: DayTape = {
    add: (trades) => {
      if (state.writers.values().next().value !== tape) return;
      for (const trade of trades) {
        const quantity = Math.abs(trade.qty);
        const second = state.seconds.get(trade.t);
        if (!second) state.seconds.set(trade.t, { last: trade.price, high: trade.price, low: trade.price, volume: quantity, valueWon: trade.price * quantity });
        else {
          second.last = trade.price;
          second.high = Math.max(second.high, trade.price);
          second.low = Math.min(second.low, trade.price);
          second.volume += quantity;
          second.valueWon += trade.price * quantity;
        }
      }
      for (const at of state.seconds.keys()) {
        if (state.seconds.size <= DAY_TAPE_SECONDS_KEPT) break;
        state.seconds.delete(at);
      }
    },
    close: () => void state.writers.delete(tape),
  };
  state.writers.add(tape);
  return tape;
}

export function withDirectDayTape(summary: SymbolDaySummary): SymbolDaySummary {
  const state = summary.venue === "combined" ? dayTapes.get(summary.symbol) : undefined;
  const since = summary.t;
  if (!state || since === null || summary.price === null) return summary;
  const day = kstDay(since);
  let { price, high, low, volume, tradeValueWon } = summary;
  let t = since;
  for (const [at, second] of state.seconds) {
    if (at <= since || kstDay(at) !== day) continue;
    if (at >= t) {
      t = at;
      price = second.last;
    }
    high = high === null ? null : Math.max(high, second.high);
    low = low === null ? null : Math.min(low, second.low);
    volume = volume === null ? null : volume + second.volume;
    tradeValueWon = tradeValueWon === null ? null : tradeValueWon + second.valueWon;
  }
  return t === since ? summary : { ...summary, price, high, low, volume, tradeValueWon, t };
}

const kstDay = (at: UnixSeconds): number => Math.floor((at + KST_OFFSET_SECONDS) / DAY_SECONDS);

function daySummaryRefreshMs(code: SymbolCode, venue: Venue, summary: SymbolDaySummary | undefined): number {
  const direct = venue === "combined" && (dayTapes.get(code)?.writers.size ?? 0) > 0;
  return direct && summary?.t != null ? DAY_SUMMARY_DIRECT_REFRESH_MS : DAY_SUMMARY_REFRESH_MS;
}

export const daySummaryQuery = (code: SymbolCode, venue: Venue) => ({
  queryKey: daySummaryQueryKey(code, venue),
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchDaySummary(code, venue, signal),
  refetchInterval: (query: { state: { data?: SymbolDaySummary } }) => daySummaryRefreshMs(code, venue, query.state.data),
  select: (summary: SymbolDaySummary) => withDirectDayTape(summary),
  staleTime: 0,
  retry: false,
});

export const fetchDaySummary = (code: SymbolCode, venue: Venue, signal?: AbortSignal) =>
  getJson<SymbolDaySummary>(`/api/symbols/${encodeURIComponent(code)}/day-summary?venue=${venue}`, signal);

export const fetchKrxClose = (code: SymbolCode, signal?: AbortSignal) =>
  getJson<SymbolKrxClose>(`/api/symbols/${encodeURIComponent(code)}/krx-close`, signal);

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
