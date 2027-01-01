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
import type { HubEvent, QuoteTier, StreamRef } from "./protocol";
import { reportRelayLimits } from "./relayLimitReporting";
import { browserRouterDeps, directQuoteSource, type DirectEngine, type RouterDeps } from "./router";
import { WANT_PRIORITY } from "./seats";
import { afterExpectedEvent, afterTradeEvent, isDown, NO_SYMBOL_PRICE, shownExpected, type SymbolPrice, symbolPriceStreams } from "./symbolPrice";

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

export function stockQuote(
  symbol: SymbolCode,
  state: QuoteState,
  venue: Venue = "combined",
): Quote | null {
  if (state.price <= 0) return null;
  const previousClose = Math.max(0, state.previousClose);
  const change = previousClose > 0 ? state.price - previousClose : 0;
  const quote: Quote = {
    symbol,
    price: state.price,
    change,
    changeRate: previousClose > 0 ? (change / previousClose) * 100 : 0,
    volume: state.volume,
    t: Math.floor(state.atMs / 1000),
    source: "realtime",
    venue,
  };
  if (state.tradedWon > 0) quote.tradedMillionWon = Math.round(state.tradedWon / 1_000_000);
  if (state.open > 0) quote.open = state.open;
  if (state.high > 0) quote.high = state.high;
  if (state.low > 0) quote.low = state.low;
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
  price: SymbolPrice;
  stop: (() => void) | null;
}

type WatchSlot = IndexSlot | StockSlot;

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

  const emitQuote = (quote: Quote | null, venue: Venue = currentVenue, withoutPreviousClose = false): void => {
    if (quote !== null && currentEmit !== null) {
      currentEmit(
        withoutPreviousClose
          ? { type: "quotes", venue, quotes: [quote], withoutPreviousClose: [quote.symbol] }
          : { type: "quotes", venue, quotes: [quote] },
      );
    }
  };

  const subscribe = (ref: StreamRef, handler: (event: HubEvent) => void, tier?: QuoteTier): (() => void) | null => {
    const options = tier === undefined ? undefined : { tier };
    if (directSource !== null && tier !== "heatmap") return directSource.subscribe(ref, handler, { ...options, priority: WANT_PRIORITY.watch });
    return reportedHub === null ? null : reportedHub.subscribe(ref, handler, options);
  };

  const attachSlot = (slot: WatchSlot, ref: StreamRef, onEvent: (event: HubEvent) => void, tier?: QuoteTier): void => {
    let syncRejected = false;
    let inSubscribe = true;
    const stop = subscribe(
      ref,
      (event) => {
        if (event.type === "rejected") {
          if (inSubscribe) syncRejected = true;
          markLimited(slot.code, true);
        } else if (event.type === "subscribed") {
          markLimited(slot.code, false);
        }
        onEvent(event);
      },
      tier,
    );
    inSubscribe = false;
    if (stop === null) {
      markLimited(slot.code, true);
      return;
    }
    slot.stop = stop;
    if (!syncRejected) markLimited(slot.code, false);
  };

  const openIndex = (slot: IndexSlot): void => {
    let baseCenti: number | undefined;
    let baseDay: number | null = null;
    let shownAtMs = Number.NEGATIVE_INFINITY;

    attachSlot(slot, { channel: "index", venue: "combined", symbol: slot.code }, (event) => {
      if (event.type !== "frame" || event.frame.body.channel !== "index") return;
      markLimited(slot.code, false);
      const data = event.frame.body.data;
      if (data.atMs < shownAtMs) return;
      const day = kstDay(Math.floor(data.atMs / 1000));
      if (event.frame.kind === "snapshot" || (baseDay !== null && baseDay !== day)) {
        baseCenti = undefined;
      }
      baseDay = day;
      const resolvedBase = indexBaseCenti(data, baseCenti);
      if (resolvedBase === null) return;
      baseCenti = resolvedBase;
      shownAtMs = data.atMs;
      emitQuote(indexQuote(slot.code, data, baseCenti));
    });
  };

  const endExpectedPrice = (symbol: SymbolCode): void => currentEmit?.({ type: "expected_price_ended", symbol });

  const settle = (slot: StockSlot, next: SymbolPrice): void => {
    const { price, code, venue } = slot;
    slot.price = next;
    if (venue !== currentVenue) return;
    const lost = next.tradeLink === "lost";
    if (lost !== (price.tradeLink === "lost")) currentEmit?.({ type: "quote_link", symbol: code, live: !lost });
    if (next.trade !== null && next.trade !== price.trade) emitQuote(stockQuote(code, next.trade, venue), venue, next.trade.previousClose <= 0);
    const expected = shownExpected(next);
    const expectedWentDown = next.expectedLink !== price.expectedLink && isDown(next.expectedLink);
    if (expected === shownExpected(price) && !expectedWentDown) return;
    if (expected === null) endExpectedPrice(code);
    else currentEmit?.({ type: "expected_price", venue, symbol: code, ...expected });
  };

  const openStock = (slot: StockSlot): void => {
    const { code, venue, tier } = slot;
    const streams = symbolPriceStreams(code, venue);
    attachSlot(
      slot,
      streams.trade,
      (event) => {
        if (slot.venue !== venue) return;
        if (event.type === "frame") markLimited(code, false);
        settle(slot, afterTradeEvent(slot.price, event, venue));
      },
      tier,
    );
    const stopTrade = slot.stop;
    const stopExpected = streams.expected === null ? null : subscribe(streams.expected, (event) => {
      if (slot.venue === venue) settle(slot, afterExpectedEvent(slot.price, event));
    }, tier);
    if (stopExpected === null) return endExpectedPrice(code);
    slot.stop = () => {
      stopTrade?.();
      stopExpected();
    };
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
                slot = { kind: "stock", code, tier: nextTier, venue: currentVenue, price: NO_SYMBOL_PRICE, stop: null };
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
              if (venueChanged) slot.price = NO_SYMBOL_PRICE;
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
