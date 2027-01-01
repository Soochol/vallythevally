import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolDaySummary } from "../api/generated/SymbolDaySummary";
import type { Venue } from "../api/generated/Venue";
import { useSymbolInfo } from "../api/queries";
import { useMarketSessionSeconds } from "../api/serverClock";
import { useServerCalendarStore } from "../api/serverMode";
import { daySummaryQueryKey, fetchDaySummary } from "../api/userData";
import { afterExpectedEvent, afterTradeEvent, NO_SYMBOL_PRICE, shownExpected, type SymbolPrice, symbolPriceStreams } from "../feed/symbolPrice";
import { type ExpectedPrice, quoteAtExpected } from "../lib/expectedQuote";
import { isIndexCode } from "../lib/symbol";
import { overlayQuote, type QuoteSource, withoutQueryTime } from "./daySummary";

interface LiveSymbol {
  readonly trade: QuoteState | null;
  readonly expected: ExpectedPrice | null;
}

interface WatchedSymbol {
  readonly code: SymbolCode;
  readonly venue: Venue;
  state: LiveSymbol;
  price: SymbolPrice;
  readonly listeners: Set<() => void>;
  stops: (() => void)[];
}

const NOTHING: LiveSymbol = { trade: null, expected: null };

export class LiveExpected {
  private readonly symbols = new Map<string, WatchedSymbol>();
  private source: QuoteSource | null = null;

  route(source: QuoteSource | null): void {
    if (source === this.source) return;
    this.source = source;
    for (const watched of this.symbols.values()) {
      this.close(watched);
      if (watched.listeners.size > 0) this.open(watched);
    }
  }

  read(code: SymbolCode, venue: Venue): LiveSymbol {
    return this.symbols.get(`${venue}:${code}`)?.state ?? NOTHING;
  }

  watch(code: SymbolCode, venue: Venue, listener: () => void): () => void {
    if (isIndexCode(code)) return () => {};
    const key = `${venue}:${code}`;
    const watched = this.symbols.get(key) ?? { code, venue, state: NOTHING, price: NO_SYMBOL_PRICE, listeners: new Set<() => void>(), stops: [] };
    this.symbols.set(key, watched);
    watched.listeners.add(listener);
    if (watched.listeners.size === 1) this.open(watched);
    return () => {
      if (watched.listeners.delete(listener) && watched.listeners.size === 0) this.close(watched);
    };
  }

  private open(watched: WatchedSymbol): void {
    const { source } = this;
    if (source === null) return;
    const { code, venue } = watched;
    const streams = symbolPriceStreams(code, venue);
    watched.stops = [source.subscribe(streams.trade, (event) => this.settle(watched, afterTradeEvent(watched.price, event, venue)))];
    if (streams.expected !== null) watched.stops.push(source.subscribe(streams.expected, (event) => this.settle(watched, afterExpectedEvent(watched.price, event))));
  }

  private close(watched: WatchedSymbol): void {
    for (const stop of watched.stops) stop();
    watched.stops = [];
    this.settle(watched, { ...NO_SYMBOL_PRICE, trade: watched.price.trade });
  }

  private settle(watched: WatchedSymbol, price: SymbolPrice): void {
    watched.price = price;
    const { trade } = price;
    const expected = shownExpected(price);
    if (watched.state.trade === trade && watched.state.expected === expected) return;
    watched.state = { trade, expected };
    for (const listener of [...watched.listeners]) listener();
  }
}

export const liveExpected = new LiveExpected();

const unfetched = (symbol: SymbolCode, venue: Venue): SymbolDaySummary => ({ symbol, venue, price: null, previousClose: null, open: null, high: null, low: null, volume: null, tradeValueWon: null, t: null });

function lastTradeQuote(code: SymbolCode, venue: Venue, state: QuoteState | null, fetched: SymbolDaySummary | undefined): Quote | null {
  const summary = withoutQueryTime(fetched ?? unfetched(code, venue));
  const { price, previousClose, volume, t } = state === null ? summary : overlayQuote(summary, state);
  if (price === null || t === null) return null;
  return { symbol: code, venue, price, change: price - (previousClose ?? Number.NaN), changeRate: 0, volume: volume ?? 0, t, source: "realtime" };
}

function useLiveSymbol(code: SymbolCode, venue: Venue, watched: boolean): LiveSymbol {
  const watch = useCallback((listener: () => void) => (watched ? liveExpected.watch(code, venue, listener) : () => {}), [code, venue, watched]);
  const read = useCallback(() => (watched ? liveExpected.read(code, venue) : NOTHING), [code, venue, watched]);
  return useSyncExternalStore(watch, read);
}

export function useVenueTrade(code: SymbolCode, venue: Venue, enabled: boolean): QuoteState | null {
  return useLiveSymbol(code, venue, enabled && !isIndexCode(code)).trade;
}

export function useExpectedQuote(code: SymbolCode, venue: Venue, enabled: boolean): Quote | null {
  const watched = enabled && venue !== "nxt" && !isIndexCode(code);
  const { trade, expected } = useLiveSymbol(code, venue, watched);
  const nxtEnabled = useSymbolInfo(watched ? code : null).data?.nxtEnabled;
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const now = useMarketSessionSeconds(expected !== null, false);
  const { data } = useQuery({
    queryKey: daySummaryQueryKey(code, venue),
    queryFn: ({ signal }) => fetchDaySummary(code, venue, signal),
    staleTime: 0,
    enabled: expected !== null,
  });
  return useMemo(() => {
    const traded = expected === null ? null : lastTradeQuote(code, venue, trade, data);
    return expected === null || traded === null ? null : quoteAtExpected(traded, expected, { venue, nxtEnabled, tradingHours, now });
  }, [code, venue, trade, expected, data, nxtEnabled, tradingHours, now]);
}
