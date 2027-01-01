import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { nextQuoteRetryPlan, retryDelay, shouldRetry } from "../api/retry";
import { subscribeMarketBoundary } from "../api/serverClock";
import type { QuotePage } from "../api/userData";
import type { Connection } from "../api/connection";
import { QUOTE_TIER_PRIORITY } from "../feed/hub";
import type { MarketSocketLike, QuoteEvent } from "../feed/marketSocket";
import type { QuoteTier } from "../feed/protocol";
import { type ExpectedPrice, isExpectedQuote, newerExpected, quoteAtExpected } from "../lib/expectedQuote";
import { kstDay } from "../lib/kst";
import type { TradingHoursByDate } from "../lib/marketSession";
import { isIndexCode } from "../lib/symbol";

export interface WatchQuote {
  readonly quote: Quote | undefined;
  readonly limited: boolean;
  readonly stale: boolean;
  readonly lastTrade?: Quote;
}

const EMPTY: WatchQuote = { quote: undefined, limited: false, stale: false };

export function liveQuoteOf(row: WatchQuote): Quote | undefined {
  return row.stale || row.limited ? undefined : row.quote;
}

export function liveOrFetchedQuoteOf(row: WatchQuote | undefined, fetched: Quote | undefined): Quote | undefined {
  return (row && liveQuoteOf(row)) ?? fetched ?? row?.quote;
}

export function tradedQuoteOf(row: WatchQuote): Quote | undefined {
  return isExpectedQuote(row.quote) ? row.lastTrade : row.quote;
}

export function liveTradedQuoteOf(row: WatchQuote): Quote | undefined {
  return row.stale || row.limited ? undefined : tradedQuoteOf(row);
}

export interface LeaseOptions {
  readonly front?: boolean;
  readonly tier?: QuoteTier;
}

interface Lease {
  readonly symbols: readonly SymbolCode[];
  readonly front: boolean;
  readonly tier: QuoteTier;
}

function sameTiers(a: ReadonlyMap<SymbolCode, QuoteTier>, b: ReadonlyMap<SymbolCode, QuoteTier>): boolean {
  if (a.size !== b.size) return false;
  for (const [code, tier] of a) if (b.get(code) !== tier) return false;
  return true;
}

interface QuoteBookDeps {
  readonly socket: Pick<MarketSocketLike, "setWatch" | "onQuotes"> & Partial<Pick<MarketSocketLike, "watch">>;
  readonly fetchQuotePages: FetchQuotePages;
  readonly now?: () => number;
  readonly nxtEnabled?: (code: SymbolCode) => boolean | undefined;
  readonly tradingHours?: () => TradingHoursByDate;
}

interface ReceivedExpectedPrice extends ExpectedPrice {
  readonly stale: boolean;
}

interface LastTrade {
  readonly quote: Quote;
  readonly stale: boolean;
}

const sameShown = (a: WatchQuote, b: WatchQuote): boolean =>
  a.stale === b.stale && a.quote?.price === b.quote?.price && a.quote?.change === b.quote?.change && a.quote?.source === b.quote?.source;

const RESUMED_REFRESH_DELAY_MS = 1_000;

type FetchQuotePages = (symbols: readonly SymbolCode[], venue: Venue) => readonly QuotePage[];

const isLiveConnection = (connection: Connection): boolean =>
  connection.socket === "open" && connection.status.realtime === "live";

function union(lists: Iterable<readonly SymbolCode[]>): SymbolCode[] {
  const seen = new Set<SymbolCode>();
  for (const list of lists) for (const code of list) seen.add(code);
  return [...seen];
}

const sameOrder = (a: readonly SymbolCode[], b: readonly SymbolCode[]) => a.length === b.length && a.every((c, i) => c === b[i]);

const preservesDayVolume = (quote: Quote): boolean =>
  isExpectedQuote(quote) || (quote.venue !== null && quote.volume === 0);

function applyPreviousClose(target: Quote, baseline: Quote): Quote {
  const previousClose = baseline.price - baseline.change;
  if (previousClose <= 0) return target;
  const change = target.price - previousClose;
  const changeRate = (change / previousClose) * 100;
  if (change === target.change && changeRate === target.changeRate) return target;
  return { ...target, change, changeRate };
}

function fillMissingDayTotals(target: Quote, baseline: Quote, onlyWhenZero: boolean): Quote {
  const preserveVolume = preservesDayVolume(target);
  const keepBaselineVolume = preserveVolume && baseline.volume > 0 && (!onlyWhenZero || target.volume === 0);
  const volume = keepBaselineVolume ? baseline.volume : target.volume;
  const sameKstDay = baseline.t <= 0 || target.t <= 0 || kstDay(baseline.t) === kstDay(target.t);
  let tradedMillionWon = target.tradedMillionWon;
  if (sameKstDay && tradedMillionWon === undefined && baseline.tradedMillionWon !== undefined) {
    const deltaVolume = preserveVolume ? 0 : Math.max(0, target.volume - baseline.volume);
    tradedMillionWon = Math.round(baseline.tradedMillionWon + (deltaVolume * target.price) / 1_000_000);
  }
  const expandRange = !preserveVolume && target.price > 0;
  const open = target.open ?? (sameKstDay ? baseline.open : undefined);
  const high =
    target.high ??
    (!sameKstDay || baseline.high === undefined
      ? undefined
      : expandRange
        ? Math.max(baseline.high, target.price)
        : baseline.high);
  const low =
    target.low ??
    (!sameKstDay || baseline.low === undefined
      ? undefined
      : expandRange
        ? Math.min(baseline.low, target.price)
        : baseline.low);
  if (
    volume === target.volume &&
    tradedMillionWon === target.tradedMillionWon &&
    open === target.open &&
    high === target.high &&
    low === target.low
  ) {
    return target;
  }
  const merged: Quote = { ...target, volume };
  if (tradedMillionWon !== undefined) merged.tradedMillionWon = tradedMillionWon;
  if (open !== undefined) merged.open = open;
  if (high !== undefined) merged.high = high;
  if (low !== undefined) merged.low = low;
  return merged;
}

function mergeRealtimeQuote(
  incoming: Quote,
  previous: Quote | undefined,
  missingPreviousClose: boolean,
  previousMissingClose: boolean,
): Quote {
  if (!previous) return incoming;
  const priced = missingPreviousClose && !previousMissingClose ? applyPreviousClose(incoming, previous) : incoming;
  return fillMissingDayTotals(priced, previous, false);
}

function backfillFromPolled(existing: Quote, polled: Quote, missingPreviousClose: boolean): Quote {
  const priced = missingPreviousClose ? applyPreviousClose(existing, polled) : existing;
  return fillMissingDayTotals(priced, polled, true);
}

/**
 * 보이는 관심종목 목록들의 현재가. 값은 실시간 `quotes`로 바뀌고, REST는 종목이 목록에 처음 들어올 때나 거래소가 바뀔 때 부른다.
 * 줄마다 같은 상태면 같은 객체를 돌려준다(`useSyncExternalStore`).
 */
export class QuoteBook {
  private readonly leases = new Set<Lease>();
  private venue: Venue = "combined";
  private watched: readonly SymbolCode[] = [];
  private watchTiers: ReadonlyMap<SymbolCode, QuoteTier> = new Map();
  private frontSymbols = new Set<SymbolCode>();
  private entries = new Map<SymbolCode, number>();
  private lastEntry = 0;
  // 서버는 이 집합이 바뀔 때만 다시 보낸다. 줄이 빠졌다 들어와도 서버가 새로 알리기 전까지는 이 값이 맞다.
  private serverLimited = new Set<SymbolCode>();
  private readonly rows = new Map<SymbolCode, WatchQuote>();
  private readonly lastTrades = new Map<SymbolCode, LastTrade>();
  private readonly expectedPrices = new Map<SymbolCode, ReceivedExpectedPrice>();
  private readonly shown = new Map<SymbolCode, WatchQuote>();
  private readonly interrupted = new Set<SymbolCode>();
  private readonly resumed = new Set<SymbolCode>();
  private readonly missingClose = new Set<SymbolCode>();
  private readonly pricedAt = new Map<SymbolCode, UnixSeconds>();
  private readonly listeners = new Map<SymbolCode, Set<() => void>>();
  private readonly primes = new Set<readonly SymbolCode[]>();
  private primeAsked = new Set<SymbolCode>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private scheduled = false;
  private live = true;
  private unsubscribeBoundary: (() => void) | undefined;

  constructor(private readonly deps: QuoteBookDeps) {
    deps.socket.onQuotes((e) => this.onEvent(e));
    deps.socket.watch?.((c) => this.onConnection(c));
  }

  lease(symbols: readonly SymbolCode[], options?: LeaseOptions): () => void {
    const lease: Lease = { symbols, front: options?.front === true, tier: options?.tier ?? "watch" };
    this.leases.add(lease);
    this.schedule();
    return () => {
      if (this.leases.delete(lease)) this.schedule();
    };
  }

  prime(symbols: readonly SymbolCode[]): () => void {
    const registered = [...symbols];
    this.primes.add(registered);
    this.schedule();
    return () => {
      this.primes.delete(registered);
    };
  }

  setVenue(venue: Venue): void {
    if (venue === this.venue) return;
    this.cancelTimers();
    this.venue = venue;
    this.entries = new Map(this.watched.map((c) => [c, ++this.lastEntry]));
    this.primeAsked = new Set();
    this.expectedPrices.clear();
    for (const code of [...this.rows.keys()]) this.drop(code);
    if (this.watched.length > 0) {
      this.deps.socket.setWatch(this.watched, venue, this.watchTiers);
      for (const code of this.watched) if (this.serverLimited.has(code)) this.setLimited(code, true);
      this.load(this.watched, 0, false);
    }
    this.loadPrimes();
  }

  clear(): void {
    this.cancelTimers();
    this.unsubscribeBoundary?.();
    this.unsubscribeBoundary = undefined;
    this.leases.clear();
    this.venue = "combined";
    this.watched = [];
    this.watchTiers = new Map();
    this.frontSymbols = new Set();
    this.entries = new Map();
    this.lastEntry = 0;
    this.serverLimited = new Set();
    this.primes.clear();
    this.primeAsked = new Set();
    this.scheduled = false;
    this.live = true;
    this.missingClose.clear();
    this.expectedPrices.clear();
    for (const code of [...this.rows.keys()]) this.drop(code);
    this.listeners.clear();
  }

  get(code: SymbolCode): WatchQuote {
    return this.shown.get(code) ?? EMPTY;
  }

  lastRatedTrade(code: SymbolCode): Quote | undefined {
    return this.missingClose.has(code) ? undefined : this.lastTrades.get(code)?.quote;
  }

  private tradeRow(code: SymbolCode): WatchQuote {
    return this.rows.get(code) ?? EMPTY;
  }

  priceReceivedAt(code: SymbolCode): UnixSeconds | null {
    return this.pricedAt.get(code) ?? null;
  }

  subscribe(code: SymbolCode, listener: () => void): () => void {
    let set = this.listeners.get(code);
    if (!set) this.listeners.set(code, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.listeners.get(code) === set) this.listeners.delete(code);
    };
  }

  // React는 목록이 바뀌면 옛 lease를 풀고 새 lease를 같은 틱에 잡는다. 한 번에 합쳐야 순서 바꾸기가 빠짐+들어옴(REST)이 되지 않는다.
  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => this.reconcile());
  }

  private orderedLists(): {
    lists: readonly (readonly SymbolCode[])[];
    front: Set<SymbolCode>;
    tiers: Map<SymbolCode, QuoteTier>;
  } {
    const watchFront: (readonly SymbolCode[])[] = [];
    const watchNormal: (readonly SymbolCode[])[] = [];
    const heatmapLists: (readonly SymbolCode[])[] = [];
    const front = new Set<SymbolCode>();
    const tiers = new Map<SymbolCode, QuoteTier>();
    for (const lease of this.leases) {
      if (lease.front) {
        for (const code of lease.symbols) front.add(code);
      }
      if (lease.tier === "watch") {
        if (lease.front) watchFront.push(lease.symbols);
        else watchNormal.push(lease.symbols);
      } else {
        heatmapLists.push(lease.symbols);
      }
      for (const code of lease.symbols) {
        const known = tiers.get(code);
        if (known === undefined || QUOTE_TIER_PRIORITY[lease.tier] < QUOTE_TIER_PRIORITY[known]) {
          tiers.set(code, lease.tier);
        }
      }
    }
    return { lists: [...watchFront, ...watchNormal, ...heatmapLists], front, tiers };
  }

  private reconcile(): void {
    this.scheduled = false;
    this.reconcileWatch();
    this.loadPrimes();
  }

  private needsPrime(code: SymbolCode): boolean {
    return !this.entries.has(code) && this.tradeRow(code).quote === undefined;
  }

  private loadPrimes(): void {
    const missing = union(this.primes).filter((c) => this.needsPrime(c) && !this.primeAsked.has(c));
    if (missing.length > 0) this.loadPrimed(missing, 0);
  }

  private loadPrimed(symbols: readonly SymbolCode[], failures: number): void {
    for (const code of symbols) this.primeAsked.add(code);
    for (const page of this.deps.fetchQuotePages(symbols, this.venue)) void this.loadPrimedPage(page, failures);
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private after(ms: number, task: () => void): void {
    const id = setTimeout(() => {
      this.timers.delete(id);
      task();
    }, ms);
    this.timers.add(id);
  }

  private cancelTimers(): void {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    this.resumed.clear();
  }

  private async loadPrimedPage(page: QuotePage, failures: number): Promise<void> {
    const asked = this.primeAsked;
    const sameVenue = () => asked === this.primeAsked;
    let quotes: Quote[];
    try {
      quotes = await page.quotes;
    } catch (e) {
      const now = this.now();
      if (!shouldRetry(failures, e, now)) return;
      this.after(retryDelay(failures, e, now), () => {
        if (!sameVenue()) return;
        const primed = new Set(union(this.primes));
        const missing = page.symbols.filter((c) => primed.has(c) && this.needsPrime(c));
        const retried = new Set(missing);
        for (const code of page.symbols) if (!retried.has(code)) asked.delete(code);
        if (missing.length > 0) this.loadPrimed(missing, failures + 1);
      });
      return;
    }
    if (!sameVenue()) return;
    for (const code of page.symbols) if (this.entries.has(code)) asked.delete(code);
    for (const q of quotes) {
      if (this.needsPrime(q.symbol)) {
        this.missingClose.delete(q.symbol);
        this.receive({ quote: q, limited: false, stale: true });
      }
    }
  }

  private reconcileWatch(): void {
    const { lists, front, tiers } = this.orderedLists();
    const prevFront = this.frontSymbols;
    this.frontSymbols = front;
    const next = union(lists);
    const newlyFrontStale = this.live
      ? next.filter((c) => front.has(c) && !prevFront.has(c) && this.entries.has(c) && this.tradeRow(c).stale && !this.tradeRow(c).limited)
      : [];
    if (sameOrder(next, this.watched) && sameTiers(tiers, this.watchTiers)) {
      if (newlyFrontStale.length > 0) this.refresh(newlyFrontStale);
      return;
    }
    const before = this.entries;
    this.watched = next;
    this.watchTiers = tiers;
    this.entries = new Map(next.map((c) => [c, before.get(c) ?? ++this.lastEntry]));
    for (const code of before.keys()) {
      if (this.entries.has(code)) continue;
      this.interrupted.delete(code);
      const row = this.rows.get(code);
      if (row === undefined) continue;
      if (row.quote === undefined) {
        this.drop(code);
      } else if (row.limited || !row.stale) {
        this.put(code, { quote: row.quote, limited: false, stale: true });
      }
    }
    this.deps.socket.setWatch(next, this.venue, tiers);
    const added = next.filter((c) => !before.has(c));
    for (const code of added) this.setLimited(code, this.serverLimited.has(code));
    const refreshed = new Set(newlyFrontStale);
    for (const code of refreshed) this.entries.set(code, ++this.lastEntry);
    const asked = next.filter((c) => !before.has(c) || refreshed.has(c));
    if (asked.length > 0) this.load(asked, 0, true);
  }

  private refresh(symbols: readonly SymbolCode[]): void {
    for (const code of symbols) this.entries.set(code, ++this.lastEntry);
    this.load(symbols, 0, true);
  }

  private load(symbols: readonly SymbolCode[], attempts: number, acceptStale: boolean, inRecovery = false): void {
    for (const page of this.deps.fetchQuotePages(symbols, this.venue)) void this.loadPage(page, attempts, acceptStale, inRecovery);
  }

  private async loadPage(page: QuotePage, attempts: number, acceptStale: boolean, inRecovery = false): Promise<void> {
    const asked = new Map(page.symbols.map((c) => [c, this.entries.get(c)] as const));
    const sameEntry = (c: SymbolCode) => asked.has(c) && asked.get(c) === this.entries.get(c);
    let quotes: Quote[];
    try {
      quotes = await page.quotes;
    } catch (e) {
      this.scheduleRetry(page.symbols, sameEntry, attempts, e, acceptStale, inRecovery);
      return;
    }
    this.applyPolled(quotes, sameEntry, acceptStale);
    this.scheduleRetry(page.symbols, sameEntry, attempts, null, acceptStale, inRecovery);
  }

  private scheduleRetry(
    symbols: readonly SymbolCode[],
    sameEntry: (code: SymbolCode) => boolean,
    attempts: number,
    error: unknown,
    acceptStale: boolean,
    inRecovery: boolean,
  ): void {
    const plan = nextQuoteRetryPlan(attempts, error, this.now(), inRecovery);
    if (plan === null) return;
    const needs = (c: SymbolCode) =>
      sameEntry(c) && (plan.emptyOnly ? this.tradeRow(c).quote === undefined : this.needsQuote(c, acceptStale) || this.needsBackfill(c));
    if (!symbols.some(needs)) return;
    this.after(plan.delayMs, () => {
      const missing = symbols.filter(needs);
      if (missing.length > 0) this.load(missing, attempts + 1, acceptStale, plan.emptyOnly);
    });
  }

  private needsQuote(code: SymbolCode, acceptStale: boolean): boolean {
    const row = this.tradeRow(code);
    return row.quote === undefined || (acceptStale && row.stale);
  }

  private needsBackfill(code: SymbolCode): boolean {
    const q = this.tradeRow(code).quote;
    if (q === undefined) return false;
    if (this.missingClose.has(code)) return true;
    if (preservesDayVolume(q) && q.volume === 0) return true;
    return q.tradedMillionWon === undefined && !isIndexCode(code);
  }

  private applyPolled(quotes: readonly Quote[], sameEntry: (code: SymbolCode) => boolean, acceptStale: boolean): void {
    for (const q of quotes) {
      if (!sameEntry(q.symbol)) continue;
      const row = this.tradeRow(q.symbol);
      if (this.needsQuote(q.symbol, acceptStale)) {
        this.missingClose.delete(q.symbol);
        this.receive({ quote: q, limited: row.limited, stale: !this.live || row.limited });
      } else if (row.quote !== undefined) {
        const lackingClose = this.missingClose.has(q.symbol);
        const merged = backfillFromPolled(row.quote, q, lackingClose);
        if (lackingClose && q.price - q.change > 0) this.missingClose.delete(q.symbol);
        if (merged !== row.quote) this.put(q.symbol, { quote: merged, limited: row.limited, stale: row.stale });
        else if (lackingClose) this.reshow(q.symbol);
      }
    }
  }

  private onConnection(connection: Connection): void {
    const nextLive = isLiveConnection(connection);
    if (nextLive === this.live) return;
    this.live = nextLive;
    if (!nextLive) {
      this.expireExpectedPrices();
      for (const code of this.watched) {
        const row = this.rows.get(code);
        if (row !== undefined && !row.stale) this.put(code, { quote: row.quote, limited: row.limited, stale: true });
      }
      return;
    }
    this.interrupted.clear();
    const toRefresh: SymbolCode[] = [];
    for (const code of this.watched) {
      if (!this.frontSymbols.has(code)) continue;
      const row = this.rows.get(code);
      if (row !== undefined && row.stale && !row.limited) toRefresh.push(code);
    }
    if (toRefresh.length > 0) this.refresh(toRefresh);
  }

  private onEvent(e: QuoteEvent): void {
    switch (e.type) {
      case "quotes": {
        if (e.venue !== this.venue) return;
        const withoutClose = e.withoutPreviousClose ? new Set(e.withoutPreviousClose) : null;
        for (const q of e.quotes) {
          if (!this.entries.has(q.symbol)) continue;
          const row = this.tradeRow(q.symbol);
          const lackingClose = withoutClose?.has(q.symbol) === true;
          const prevLackingClose = this.missingClose.has(q.symbol);
          const quote = mergeRealtimeQuote(q, row.quote, lackingClose, prevLackingClose);
          const resolvedClose = !lackingClose || (row.quote !== undefined && !prevLackingClose && row.quote.price - row.quote.change > 0);
          if (resolvedClose) this.missingClose.delete(q.symbol);
          else this.missingClose.add(q.symbol);
          this.receive({ quote, limited: row.limited, stale: !this.live || row.limited });
        }
        return;
      }
      case "expected_price": {
        if (e.venue !== this.venue || !this.entries.has(e.symbol)) return;
        const known = this.expectedPrices.get(e.symbol);
        const newer = newerExpected({ price: e.price, previousClose: e.previousClose, t: e.t }, known);
        if (newer === known) return;
        this.expectedPrices.set(e.symbol, { ...newer, stale: false });
        this.unsubscribeBoundary ??= subscribeMarketBoundary(() => {
          for (const code of this.expectedPrices.keys()) this.reshow(code);
        });
        this.reshow(e.symbol);
        return;
      }
      case "expected_price_ended": {
        if (this.entries.has(e.symbol) && this.expectedPrices.delete(e.symbol)) this.reshow(e.symbol);
        return;
      }
      case "quote_link": {
        this.onQuoteLink(e.symbol, e.live);
        return;
      }
      case "watch_limited": {
        this.serverLimited = new Set(e.symbols);
        const recovered: SymbolCode[] = [];
        for (const code of this.watched) {
          const limited = this.serverLimited.has(code);
          const wasLimited = this.tradeRow(code).limited;
          this.setLimited(code, limited);
          if (wasLimited && !limited && this.live && this.frontSymbols.has(code)) recovered.push(code);
        }
        if (recovered.length > 0) this.refresh(recovered);
        return;
      }
      case "resync": {
        this.serverLimited = new Set();
        this.expireExpectedPrices();
        const recovered: SymbolCode[] = [];
        for (const code of this.watched) {
          const row = this.rows.get(code);
          if (row === undefined) continue;
          const changed = row.limited || !row.stale;
          if (!changed) continue;
          this.put(code, { quote: row.quote, limited: false, stale: true });
          if (this.live && this.frontSymbols.has(code)) recovered.push(code);
        }
        if (recovered.length > 0) this.refresh(recovered);
        return;
      }
    }
  }

  private onQuoteLink(code: SymbolCode, live: boolean): void {
    if (!this.entries.has(code)) return;
    if (!live) {
      this.interrupted.add(code);
      const row = this.rows.get(code);
      if (row !== undefined && !row.stale) this.put(code, { quote: row.quote, limited: row.limited, stale: true });
      return;
    }
    if (!this.interrupted.delete(code) || !this.live || !this.frontSymbols.has(code)) return;
    this.resumed.add(code);
    if (this.resumed.size > 1) return;
    this.after(RESUMED_REFRESH_DELAY_MS, () => {
      const waiting = [...this.resumed].filter((c) => this.live && this.entries.has(c) && !this.interrupted.has(c) && this.tradeRow(c).stale && !this.tradeRow(c).limited);
      this.resumed.clear();
      if (waiting.length > 0) this.refresh(waiting);
    });
  }

  private setLimited(code: SymbolCode, limited: boolean): void {
    const row = this.tradeRow(code);
    const stale = limited ? true : row.stale;
    if (row.limited !== limited || row.stale !== stale) this.put(code, { quote: row.quote, limited, stale });
  }

  private receive(row: WatchQuote & { readonly quote: Quote }): void {
    this.pricedAt.set(row.quote.symbol, Math.floor(this.now() / 1000));
    this.put(row.quote.symbol, row);
  }

  private drop(code: SymbolCode): void {
    this.interrupted.delete(code);
    this.missingClose.delete(code);
    this.pricedAt.delete(code);
    this.lastTrades.delete(code);
    this.expectedPrices.delete(code);
    this.shown.delete(code);
    if (this.rows.delete(code)) this.notify(code);
  }

  private put(code: SymbolCode, row: WatchQuote): void {
    this.rows.set(code, row);
    this.keepTrade(code, row);
    this.shown.set(code, this.shownRow(code, row));
    this.notify(code);
  }

  private keepTrade(code: SymbolCode, row: WatchQuote): void {
    if (row.quote !== undefined && !isExpectedQuote(row.quote)) {
      this.lastTrades.set(code, { quote: row.quote, stale: row.stale });
      return;
    }
    const known = this.lastTrades.get(code);
    if (known !== undefined && row.stale) this.lastTrades.set(code, { quote: known.quote, stale: true });
  }

  private expireExpectedPrices(): void {
    for (const [code, expected] of this.expectedPrices) {
      this.expectedPrices.set(code, { ...expected, stale: true });
      this.reshow(code);
    }
  }

  private reshow(code: SymbolCode): void {
    const row = this.rows.get(code);
    if (row === undefined) return;
    const next = this.shownRow(code, row);
    if (sameShown(this.get(code), next)) return;
    this.shown.set(code, next);
    this.notify(code);
  }

  private shownRow(code: SymbolCode, row: WatchQuote): WatchQuote {
    const expected = this.expectedQuote(code, row.quote);
    if (expected === null && !isExpectedQuote(row.quote)) return row;
    const known = this.lastTrades.get(code);
    const lastTrade = known?.stale === false ? known.quote : undefined;
    return {
      quote: expected ?? row.quote,
      limited: row.limited,
      stale: expected === null ? row.stale : !this.live || row.limited || !this.entries.has(code) || this.expectedPrices.get(code)?.stale === true,
      ...(lastTrade !== undefined && { lastTrade }),
    };
  }

  private expectedQuote(code: SymbolCode, traded: Quote | undefined): Quote | null {
    const expected = this.expectedPrices.get(code);
    if (traded === undefined || expected === undefined || (expected.previousClose <= 0 && this.missingClose.has(code))) return null;
    return quoteAtExpected(traded, expected, {
      venue: this.venue,
      nxtEnabled: this.deps.nxtEnabled?.(code),
      tradingHours: this.deps.tradingHours?.(),
      now: Math.floor(this.now() / 1000),
    });
  }

  private notify(code: SymbolCode): void {
    for (const l of this.listeners.get(code) ?? []) l();
  }
}
