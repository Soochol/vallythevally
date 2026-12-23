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
import type { HubEvent } from "../feed/protocol";
import { type ExpectedPrice, quoteAtExpected } from "../lib/expectedQuote";
import { kstDay, kstDayStart } from "../lib/kst";
import { isIndexCode } from "../lib/symbol";
import { overlayQuote, type QuoteSource, supersedes } from "./daySummary";

type Channel = "quote" | "expected";

interface LiveSymbol {
  readonly trade: QuoteState | null;
  readonly expected: ExpectedPrice | null;
}

interface WatchedSymbol {
  readonly code: SymbolCode;
  readonly venue: Venue;
  state: LiveSymbol;
  trade: QuoteState | null;
  expected: ExpectedPrice | null;
  readonly lost: Set<Channel>;
  readonly listeners: Set<() => void>;
  stops: (() => void)[];
}

const NOTHING: LiveSymbol = { trade: null, expected: null };

const dayOfMs = (atMs: number): number => kstDay(Math.floor(atMs / 1000));

function keepingPreviousClose(next: QuoteState, shown: QuoteState | null): QuoteState {
  if (next.previousClose > 0 || shown === null || dayOfMs(shown.atMs) !== dayOfMs(next.atMs)) return next;
  return { ...next, previousClose: shown.previousClose };
}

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
    const watched = this.symbols.get(key) ?? { code, venue, state: NOTHING, trade: null, expected: null, lost: new Set<Channel>(), listeners: new Set<() => void>(), stops: [] };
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
    const { code: symbol, venue } = watched;
    watched.stops = [source.subscribe({ channel: "quote", venue, symbol }, (event) => this.receive(watched, "quote", event))];
    if (venue !== "nxt") watched.stops.push(source.subscribe({ channel: "expected", venue: "combined", symbol }, (event) => this.receive(watched, "expected", event)));
  }

  private close(watched: WatchedSymbol): void {
    for (const stop of watched.stops) stop();
    watched.stops = [];
    watched.lost.clear();
    watched.expected = null;
    this.publish(watched);
  }

  private receive(watched: WatchedSymbol, channel: Channel, event: HubEvent): void {
    if (event.type === "rejected" || (event.type === "link" && !event.live)) {
      watched.lost.add(channel);
      watched.expected = null;
    } else {
      watched.lost.delete(channel);
      if (event.type === "frame") this.take(watched, event);
    }
    this.publish(watched);
  }

  private take(watched: WatchedSymbol, { frame }: Extract<HubEvent, { type: "frame" }>): void {
    if (frame.body.channel === "quote" && frame.venue === watched.venue) {
      const next = frame.body.data;
      if (supersedes(next, watched.trade)) watched.trade = keepingPreviousClose(next, watched.trade);
      return;
    }
    if (frame.body.channel !== "expected") return;
    const { atMs, price, previousClose } = frame.body.data;
    const t = Math.floor(atMs / 1000);
    if (price <= 0 || (watched.expected !== null && watched.expected.t > t)) return;
    watched.expected = { price, t, previousClose };
  }

  private publish(watched: WatchedSymbol): void {
    const { state, trade } = watched;
    const expected = watched.lost.size === 0 ? watched.expected : null;
    if (state.trade === trade && state.expected === expected) return;
    watched.state = { trade, expected };
    for (const listener of [...watched.listeners]) listener();
  }
}

export const liveExpected = new LiveExpected();

const unfetched = (symbol: SymbolCode, venue: Venue): SymbolDaySummary => ({ symbol, venue, price: null, previousClose: null, open: null, high: null, low: null, volume: null, tradeValueWon: null, t: null });

const withoutQueryTime = (summary: SymbolDaySummary): SymbolDaySummary => (summary.t === null || (summary.volume ?? 0) > 0 ? summary : { ...summary, t: kstDayStart(summary.t) });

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
