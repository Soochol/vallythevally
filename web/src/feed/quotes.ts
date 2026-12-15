import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import type { IndexState } from "../api/generated/contract/IndexState";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { QuoteEvent, WatchRoute } from "./marketSocket";
import { kstDay } from "../lib/kst";
import { isIndexCode } from "../lib/symbol";
import type { HubFeed } from "./client";
import { indexBaseCenti } from "./hub";
import type { HubEvent, QuoteTier } from "./protocol";
import { reportRelayLimits } from "./relayLimitReporting";
import { browserRouterDeps, directQuoteSource, type DirectEngine, type RouterDeps } from "./router";
import { WANT_PRIORITY } from "./seats";

export function indexQuote(symbol: SymbolCode, state: IndexState, fallbackBaseCenti?: number): Quote | null {
  const baseCenti = indexBaseCenti(state, fallbackBaseCenti);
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

export function stockQuote(symbol: SymbolCode, state: QuoteState): Quote | null {
  if (state.previousClose <= 0) return null;
  const change = state.price - state.previousClose;
  const quote: Quote = {
    symbol,
    price: state.price,
    change,
    changeRate: (change / state.previousClose) * 100,
    volume: state.volume,
    t: Math.floor(state.atMs / 1000),
    source: "realtime",
    venue: "combined",
  };
  if (state.tradedWon > 0) quote.tradedMillionWon = Math.round(state.tradedWon / 1_000_000);
  return quote;
}

export interface PublicWatchRouteOptions {
  readonly hub: (Pick<HubFeed, "subscribe"> & Partial<Pick<HubFeed, "batch">>) | null;
  readonly direct: DirectEngine | null;
  readonly deps?: RouterDeps;
}

interface WatchSlot {
  readonly kind: "index" | "stock";
  readonly code: SymbolCode;
  tier: QuoteTier;
  stop: (() => void) | null;
}

export function publicWatchRoute({ hub, direct, deps = browserRouterDeps }: PublicWatchRouteOptions): WatchRoute {
  const reportedHub = hub === null ? null : reportRelayLimits(hub);
  const directSource = direct !== null ? directQuoteSource(direct, reportedHub, deps) : null;
  const slots = new Map<SymbolCode, WatchSlot>();
  const limitedSet = new Set<SymbolCode>();
  let currentVenue: Venue = "combined";
  let currentEmit: ((event: QuoteEvent) => void) | null = null;
  let batching = false;
  let limitedDirty = false;

  const emitLimited = (): void => {
    currentEmit?.({ type: "watch_limited", symbols: [...limitedSet].sort() });
  };

  const setLimited = (code: SymbolCode, limited: boolean): boolean => {
    if (limited) {
      if (limitedSet.has(code)) return false;
      limitedSet.add(code);
      return true;
    }
    return limitedSet.delete(code);
  };

  const markLimited = (code: SymbolCode, limited: boolean): void => {
    if (!setLimited(code, limited)) return;
    if (batching) {
      limitedDirty = true;
      return;
    }
    emitLimited();
  };

  const emitQuote = (quote: Quote | null): void => {
    if (quote !== null && currentEmit !== null) {
      currentEmit({ type: "quotes", venue: currentVenue, quotes: [quote] });
    }
  };

  const openIndex = (slot: WatchSlot): void => {
    if (reportedHub === null) {
      markLimited(slot.code, true);
      return;
    }
    let baseCenti: number | undefined;
    let baseDay: number | null = null;
    slot.stop = reportedHub.subscribe({ channel: "index", venue: "combined", symbol: slot.code }, (event) => {
      if (event.type === "rejected") {
        markLimited(slot.code, true);
        return;
      }
      if (event.type === "subscribed") {
        markLimited(slot.code, false);
        return;
      }
      if (event.type !== "frame" || event.frame.body.channel !== "index") return;
      markLimited(slot.code, false);
      const data = event.frame.body.data;
      const day = kstDay(Math.floor(data.atMs / 1000));
      if (event.frame.kind === "snapshot" || (baseDay !== null && baseDay !== day)) {
        baseCenti = undefined;
      }
      baseDay = day;
      const resolvedBase = indexBaseCenti(data, baseCenti);
      if (resolvedBase === null) return;
      baseCenti = resolvedBase;
      emitQuote(indexQuote(slot.code, data, baseCenti));
    });
  };

  const subscribeStock = (slot: WatchSlot, handler: (event: HubEvent) => void): (() => void) | null => {
    const ref = { channel: "quote" as const, venue: "combined" as const, symbol: slot.code };
    if (slot.tier === "heatmap") {
      return reportedHub === null ? null : reportedHub.subscribe(ref, handler, { tier: "heatmap" });
    }
    if (directSource !== null) {
      const priority = slot.tier === "screener" ? WANT_PRIORITY.screener : WANT_PRIORITY.watch;
      return directSource.subscribe(ref, handler, { priority, tier: slot.tier });
    }
    return reportedHub === null ? null : reportedHub.subscribe(ref, handler, { tier: slot.tier });
  };

  const openStock = (slot: WatchSlot): void => {
    if (currentVenue !== "combined") {
      markLimited(slot.code, true);
      return;
    }
    let syncRejected = false;
    let inSubscribe = true;
    const stop = subscribeStock(slot, (event) => {
      if (event.type === "rejected") {
        if (inSubscribe) syncRejected = true;
        markLimited(slot.code, true);
        return;
      }
      if (event.type === "subscribed") {
        markLimited(slot.code, false);
        return;
      }
      if (event.type === "frame" && event.frame.body.channel === "quote") {
        markLimited(slot.code, false);
        emitQuote(stockQuote(slot.code, event.frame.body.data));
      }
    });
    inSubscribe = false;
    if (stop === null) {
      markLimited(slot.code, true);
      return;
    }
    slot.stop = stop;
    if (!syncRejected) markLimited(slot.code, false);
  };

  const closeSlot = (slot: WatchSlot): void => {
    slot.stop?.();
    slot.stop = null;
  };

  const runBatched = (run: () => void): void => {
    if (hub?.batch) hub.batch(run);
    else run();
  };

  return {
    watch: (symbols, venue, emit, tiers) => {
      currentVenue = venue;
      currentEmit = emit;
      const wanted = new Set<SymbolCode>(symbols);
      batching = true;
      limitedDirty = false;
      try {
        runBatched(() => {
          for (const [code, slot] of [...slots]) {
            if (wanted.has(code)) continue;
            slots.delete(code);
            closeSlot(slot);
            markLimited(code, false);
          }

          for (const code of wanted) {
            const nextTier: QuoteTier = tiers?.get(code) ?? "watch";
            let slot = slots.get(code);
            if (slot === undefined) {
              slot = { kind: isIndexCode(code) ? "index" : "stock", code, tier: nextTier, stop: null };
              slots.set(code, slot);
              if (slot.kind === "index") openIndex(slot);
              else openStock(slot);
              continue;
            }
            if (slot.kind === "stock") {
              const tierChanged = slot.tier !== nextTier;
              slot.tier = nextTier;
              if (currentVenue !== "combined") {
                closeSlot(slot);
                markLimited(code, true);
              } else if (tierChanged) {
                const prevStop = slot.stop;
                slot.stop = null;
                openStock(slot);
                prevStop?.();
              } else if (slot.stop === null) {
                openStock(slot);
              }
            }
          }
        });
      } finally {
        batching = false;
        if (limitedDirty) {
          limitedDirty = false;
          emitLimited();
        }
      }
    },
    stop: () => {
      runBatched(() => {
        for (const slot of slots.values()) closeSlot(slot);
      });
      slots.clear();
      limitedSet.clear();
      currentEmit = null;
      batching = false;
      limitedDirty = false;
    },
  };
}
