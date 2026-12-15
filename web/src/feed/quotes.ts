import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import type { IndexState } from "../api/generated/contract/IndexState";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { QuoteEvent, WatchRoute } from "./marketSocket";
import { kstDay } from "../lib/kst";
import { isIndexCode } from "../lib/symbol";
import type { SubscribableHub } from "./client";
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

export function stockQuote(symbol: SymbolCode, state: QuoteState, venue: Venue = "combined"): Quote | null {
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
    venue,
  };
  if (state.tradedWon > 0) quote.tradedMillionWon = Math.round(state.tradedWon / 1_000_000);
  return quote;
}

export interface PublicWatchRouteOptions {
  readonly hub: SubscribableHub | null;
  readonly direct: DirectEngine | null;
  readonly deps?: RouterDeps;
}

interface IndexSlot {
  readonly kind: "index";
  readonly code: SymbolCode;
  stop: (() => void) | null;
}

interface StockSlot {
  readonly kind: "stock";
  readonly code: SymbolCode;
  tier: QuoteTier;
  venue: Venue;
  stop: (() => void) | null;
}

type WatchSlot = IndexSlot | StockSlot;

export function publicWatchRoute({ hub, direct, deps = browserRouterDeps }: PublicWatchRouteOptions): WatchRoute {
  const reportedHub = hub === null ? null : reportRelayLimits(hub);
  const directSource = direct !== null ? directQuoteSource(direct, reportedHub, deps) : null;
  const directIndexSource = direct !== null ? directQuoteSource(direct, null, deps) : null;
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

  const emitQuote = (quote: Quote | null, venue: Venue = currentVenue): void => {
    if (quote !== null && currentEmit !== null) {
      currentEmit({ type: "quotes", venue, quotes: [quote] });
    }
  };

  const openIndex = (slot: IndexSlot): void => {
    const ref = { channel: "index" as const, venue: "combined" as const, symbol: slot.code };
    let baseCenti: number | undefined;
    let baseDay: number | null = null;

    const handleFrame = (event: HubEvent): void => {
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
    };

    const openDirectIndex = (): void => {
      if (directIndexSource === null) {
        markLimited(slot.code, true);
        return;
      }
      let syncRejected = false;
      let inSubscribe = true;
      const stop = directIndexSource.subscribe(
        ref,
        (event) => {
          if (event.type === "rejected") {
            if (inSubscribe) syncRejected = true;
            markLimited(slot.code, true);
            return;
          }
          if (event.type === "subscribed") {
            markLimited(slot.code, false);
            return;
          }
          handleFrame(event);
        },
        { priority: WANT_PRIORITY.watch },
      );
      inSubscribe = false;
      slot.stop = stop;
      if (!syncRejected) markLimited(slot.code, false);
    };

    if (reportedHub === null) {
      openDirectIndex();
      return;
    }

    let hubStop: (() => void) | null = null;
    let hubClosed = false;
    let fellBack = false;
    const stopHub = (): void => {
      if (hubClosed) return;
      hubClosed = true;
      hubStop?.();
      hubStop = null;
    };

    hubStop = reportedHub.subscribe(ref, (event) => {
      if (hubClosed) return;
      if (event.type === "rejected") {
        if (directIndexSource !== null) {
          fellBack = true;
          stopHub();
          openDirectIndex();
          return;
        }
        markLimited(slot.code, true);
        return;
      }
      if (event.type === "subscribed") {
        markLimited(slot.code, false);
        return;
      }
      handleFrame(event);
    });

    if (fellBack) {
      hubStop();
      hubStop = null;
      return;
    }
    slot.stop = stopHub;
  };

  const subscribeStock = (slot: StockSlot, handler: (event: HubEvent) => void): (() => void) | null => {
    const ref = { channel: "quote" as const, venue: slot.venue, symbol: slot.code };
    if (slot.tier === "heatmap") {
      return reportedHub === null ? null : reportedHub.subscribe(ref, handler, { tier: "heatmap" });
    }
    if (directSource !== null) {
      const priority = slot.tier === "screener" ? WANT_PRIORITY.screener : WANT_PRIORITY.watch;
      return directSource.subscribe(ref, handler, { priority, tier: slot.tier });
    }
    return reportedHub === null ? null : reportedHub.subscribe(ref, handler, { tier: slot.tier });
  };

  const openStock = (slot: StockSlot): void => {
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
        if (event.frame.venue !== currentVenue) return;
        markLimited(slot.code, false);
        emitQuote(stockQuote(slot.code, event.frame.body.data, event.frame.venue), event.frame.venue);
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
              if (isIndexCode(code)) {
                slot = { kind: "index", code, stop: null };
                slots.set(code, slot);
                openIndex(slot);
              } else {
                slot = { kind: "stock", code, tier: nextTier, venue: currentVenue, stop: null };
                slots.set(code, slot);
                openStock(slot);
              }
              continue;
            }
            if (slot.kind === "stock") {
              const tierChanged = slot.tier !== nextTier;
              const venueChanged = slot.venue !== currentVenue;
              slot.tier = nextTier;
              slot.venue = currentVenue;
              if (tierChanged || venueChanged) {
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
