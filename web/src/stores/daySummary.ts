import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolDaySummary } from "../api/generated/SymbolDaySummary";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { serverNow, useServerClock } from "../api/serverClock";
import { daySummaryQueryKey, fetchDaySummary } from "../api/userData";
import type { HubEvent, StreamRef } from "../feed/protocol";
import { kstDay, kstDayStart, kstDayStartOf } from "../lib/kst";
import { isIndexCode } from "../lib/symbol";

export const DAY_SUMMARY_REFRESH_MS = 5_000;
export const DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS = 60_000;

export interface QuoteSource {
  subscribe(ref: StreamRef, handler: (event: HubEvent) => void): () => void;
}

export interface LiveDay {
  readonly quote: QuoteState | null;
  readonly liveSinceMs: number | null;
  readonly caughtUp: boolean;
}

interface WatchedDay {
  day: LiveDay;
  readonly listeners: Set<() => void>;
  stop: (() => void) | null;
}

const NOT_LIVE: LiveDay = { quote: null, liveSinceMs: null, caughtUp: false };

const secondOf = (quote: QuoteState): UnixSeconds => Math.floor(quote.atMs / 1000);

export const supersedes = (next: QuoteState, shown: QuoteState | null): boolean =>
  next.price > 0 && (shown === null || next.atMs > shown.atMs || (next.atMs === shown.atMs && next.volume >= shown.volume));

export class LiveDays {
  private readonly days = new Map<SymbolCode, WatchedDay>();
  private source: QuoteSource | null = null;

  constructor(private readonly nowMs: () => number = Date.now) {}

  route(source: QuoteSource | null): void {
    if (source === this.source) return;
    this.source = source;
    for (const [code, watched] of this.days) {
      this.close(watched);
      if (watched.listeners.size > 0) this.open(code, watched);
    }
  }

  read(code: SymbolCode): LiveDay {
    return this.days.get(code)?.day ?? NOT_LIVE;
  }

  watch(code: SymbolCode, listener: () => void): () => void {
    const watched = this.days.get(code) ?? { day: NOT_LIVE, listeners: new Set<() => void>(), stop: null };
    this.days.set(code, watched);
    watched.listeners.add(listener);
    if (watched.listeners.size === 1) this.open(code, watched);
    return () => {
      if (watched.listeners.delete(listener) && watched.listeners.size === 0) this.close(watched);
    };
  }

  private open(code: SymbolCode, watched: WatchedDay): void {
    if (this.source === null) return;
    watched.stop = this.source.subscribe({ channel: "quote", venue: "combined", symbol: code }, (event) => this.receive(watched, event));
  }

  private close(watched: WatchedDay): void {
    watched.stop?.();
    watched.stop = null;
    this.update(watched, { ...watched.day, liveSinceMs: null, caughtUp: false });
  }

  private receive(watched: WatchedDay, event: HubEvent): void {
    const { day } = watched;
    if (event.type === "rejected" || (event.type === "link" && !event.live)) {
      this.update(watched, { ...day, liveSinceMs: null, caughtUp: false });
      return;
    }
    const liveSinceMs = day.liveSinceMs ?? this.nowMs();
    if (event.type !== "frame") {
      this.update(watched, { ...day, liveSinceMs });
      return;
    }
    if (event.frame.body.channel !== "quote" || event.frame.venue !== "combined") return;
    const next = event.frame.body.data;
    const quote = supersedes(next, day.quote) ? next : day.quote;
    this.update(watched, event.frame.kind === "cache" ? { ...day, quote } : { quote, liveSinceMs, caughtUp: true });
  }

  private update(watched: WatchedDay, next: LiveDay): void {
    const { day } = watched;
    if (day.quote === next.quote && day.liveSinceMs === next.liveSinceMs && day.caughtUp === next.caughtUp) return;
    watched.day = next;
    for (const listener of [...watched.listeners]) listener();
  }
}

export const liveDays = new LiveDays();

const known = (value: number): number | null => (value > 0 ? value : null);

export function withLiveQuote(summary: SymbolDaySummary, quote: QuoteState | null): SymbolDaySummary {
  return summary.venue !== "combined" || quote === null ? summary : overlayQuote(summary, quote);
}

export function overlayQuote(summary: SymbolDaySummary, quote: QuoteState): SymbolDaySummary {
  const t = secondOf(quote);
  const sameDay = summary.t === null || kstDay(summary.t) === kstDay(t);
  if (summary.t !== null && (t < summary.t || (t === summary.t && quote.volume < (summary.volume ?? 0)))) return summary;
  const earlier = sameDay ? summary : null;
  return {
    ...summary,
    price: quote.price,
    previousClose: known(quote.previousClose) ?? earlier?.previousClose ?? null,
    open: known(quote.open) ?? earlier?.open ?? null,
    high: known(quote.high) ?? earlier?.high ?? null,
    low: known(quote.low) ?? earlier?.low ?? null,
    volume: known(quote.volume) ?? earlier?.volume ?? null,
    tradeValueWon: known(quote.tradedWon) ?? earlier?.tradeValueWon ?? null,
    t,
  };
}

export const withoutQueryTime = (summary: SymbolDaySummary): SymbolDaySummary => (summary.t === null || (summary.volume ?? 0) > 0 ? summary : { ...summary, t: kstDayStart(summary.t) });

interface FetchedSummary {
  readonly data?: SymbolDaySummary;
  readonly dataUpdatedAt: number;
}

export function daySummaryRefreshMs(fetched: FetchedSummary, day: LiveDay, now: UnixSeconds): number {
  if (fetched.data === undefined || day.liveSinceMs === null) return DAY_SUMMARY_REFRESH_MS;
  if (!day.caughtUp && fetched.dataUpdatedAt < day.liveSinceMs) return DAY_SUMMARY_REFRESH_MS;
  const today = kstDay(now);
  const { t } = withLiveQuote(fetched.data, day.quote);
  if (t === null || kstDay(t) !== today) return DAY_SUMMARY_AWAITING_TRADES_REFRESH_MS;
  return (kstDayStartOf(today + 1) - now) * 1000;
}

const serverSeconds = (): UnixSeconds => Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);

export function useDaySummary(code: SymbolCode, venue: Venue, enabled: boolean): SymbolDaySummary | undefined {
  const carried = venue === "combined" && !isIndexCode(code);
  const watched = carried && enabled;
  const watch = useCallback((listener: () => void) => (watched ? liveDays.watch(code, listener) : () => {}), [code, watched]);
  const read = useCallback(() => (carried ? liveDays.read(code) : NOT_LIVE), [code, carried]);
  const day = useSyncExternalStore(watch, read);
  const { data } = useQuery({
    queryKey: daySummaryQueryKey(code, venue),
    queryFn: ({ signal }) => fetchDaySummary(code, venue, signal),
    refetchInterval: ({ state }) => daySummaryRefreshMs(state, read(), serverSeconds()),
    staleTime: 0,
    enabled,
  });
  return useMemo(() => data && withLiveQuote(data, day.quote), [data, day.quote]);
}
