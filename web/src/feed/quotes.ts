import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import type { IndexState } from "../api/generated/contract/IndexState";
import type { QuoteEvent, WatchRoute } from "../api/socket";
import { kstDay } from "../lib/kst";
import { isIndexCode } from "../lib/symbol";
import type { HubFeed } from "./client";

function baseCentiOf(state: IndexState, fallbackBaseCenti?: number): number | null {
  const base = state.changeCenti !== null ? state.levelCenti - state.changeCenti : fallbackBaseCenti;
  return base !== undefined && base > 0 ? base : null;
}

export function indexQuote(symbol: SymbolCode, state: IndexState, fallbackBaseCenti?: number): Quote | null {
  const baseCenti = baseCentiOf(state, fallbackBaseCenti);
  if (baseCenti === null) return null;
  const changeCenti = state.levelCenti - baseCenti;
  return {
    symbol,
    price: state.levelCenti / 100,
    change: changeCenti / 100,
    changeRate: (changeCenti / baseCenti) * 100,
    volume: state.cumulativeVolume,
    t: Math.floor(state.atMs / 1000),
    source: "realtime",
    venue: null,
  };
}

export function hubWatchRoute(feed: Pick<HubFeed, "subscribe">, rest: WatchRoute): WatchRoute {
  const active = new Map<SymbolCode, () => void>();
  let currentVenue: Venue = "combined";
  let currentEmit: ((event: QuoteEvent) => void) | null = null;
  return {
    watch: (symbols, venue, emit) => {
      currentVenue = venue;
      currentEmit = emit;
      const indexes = new Set<SymbolCode>();
      const stocks: SymbolCode[] = [];
      for (const code of symbols) {
        if (isIndexCode(code)) indexes.add(code);
        else stocks.push(code);
      }
      for (const [code, stop] of [...active]) {
        if (indexes.has(code)) continue;
        stop();
        active.delete(code);
      }
      for (const code of indexes) {
        if (active.has(code)) continue;
        let baseCenti: number | undefined;
        let baseDay: number | null = null;
        const stop = feed.subscribe({ channel: "index", venue: "combined", symbol: code }, (event) => {
          if ((event.type !== "frame" && event.type !== "cache") || event.frame.body.channel !== "index") return;
          const data = event.frame.body.data;
          const day = kstDay(Math.floor(data.atMs / 1000));
          if ((event.type === "frame" && event.frame.kind === "snapshot") || (baseDay !== null && baseDay !== day)) {
            baseCenti = undefined;
          }
          baseDay = day;
          const resolvedBase = baseCentiOf(data, baseCenti);
          if (resolvedBase === null) return;
          baseCenti = resolvedBase;
          const quote = indexQuote(code, data, baseCenti);
          if (quote !== null && currentEmit !== null) currentEmit({ type: "quotes", venue: currentVenue, quotes: [quote] });
        });
        active.set(code, stop);
      }
      rest.watch(stocks, venue, emit);
    },
    stop: () => {
      for (const stop of active.values()) stop();
      active.clear();
      currentEmit = null;
      rest.stop();
    },
  };
}
