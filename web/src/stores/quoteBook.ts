import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { ApiRequestError } from "../api/http";
import { retryDelay, shouldRetry } from "../api/retry";
import type { QuotePage } from "../api/userData";
import type { Connection } from "../api/connection";
import { QUOTE_TIER_PRIORITY } from "../feed/hub";
import type { MarketSocketLike, QuoteEvent } from "../feed/marketSocket";
import type { QuoteTier } from "../feed/protocol";
import { isIndexCode } from "../lib/symbol";

/** 관심종목 한 줄의 값. `limited`는 서버가 실시간 자리를 주지 못한 종목이다. */
export interface WatchQuote {
  readonly quote: Quote | undefined;
  readonly limited: boolean;
  readonly stale: boolean;
}

const EMPTY: WatchQuote = { quote: undefined, limited: false, stale: false };

export function liveQuoteOf(row: WatchQuote): Quote | undefined {
  return row.stale || row.limited ? undefined : row.quote;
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

type FetchQuotePages = (symbols: readonly SymbolCode[], venue: Venue) => readonly QuotePage[];

const MISSING_RECOVERY_DELAYS_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000];

function isRecoverableQuoteError(error: unknown): boolean {
  if (!(error instanceof ApiRequestError) || error.manualActionRequired) return false;
  switch (error.code) {
    case "network":
    case "internal":
    case "kiwoom_unavailable":
    case "kiwoom_auth_failed":
    case "collector_unavailable":
    case "screener_not_ready":
    case "not_prepared":
    case "rate_limited":
    case "conflict":
    case "stale_revision":
      return true;
    case "bad_request":
    case "forbidden":
    case "method_not_allowed":
    case "not_found":
    case "payload_too_large":
    case "signed_out":
    case "unknown_symbol":
      return false;
    default: {
      const _exhaustive: never = error.code;
      return _exhaustive;
    }
  }
}

function missingRecoveryDelayMs(attempts: number, error: unknown, now: number): number {
  const step = MISSING_RECOVERY_DELAYS_MS[Math.min(attempts, MISSING_RECOVERY_DELAYS_MS.length - 1)]!;
  if (error instanceof ApiRequestError && error.retryAt !== null) {
    return Math.max(step, Math.max(0, Math.ceil(error.retryAt * 1000 - now)));
  }
  return step;
}

const isLiveConnection = (connection: Connection): boolean =>
  connection.socket === "open" && connection.status.realtime === "live";

function union(lists: Iterable<readonly SymbolCode[]>): SymbolCode[] {
  const seen = new Set<SymbolCode>();
  for (const list of lists) for (const code of list) seen.add(code);
  return [...seen];
}

const sameOrder = (a: readonly SymbolCode[], b: readonly SymbolCode[]) => a.length === b.length && a.every((c, i) => c === b[i]);

const preservesDayVolume = (quote: Quote): boolean =>
  quote.source === "expected" || ((quote.venue === "krx" || quote.venue === "nxt") && quote.volume === 0);

function fillMissingDayTotals(target: Quote, baseline: Quote, onlyWhenZero: boolean): Quote {
  const preserveVolume = preservesDayVolume(target);
  const keepBaselineVolume = preserveVolume && baseline.volume > 0 && (!onlyWhenZero || target.volume === 0);
  const volume = keepBaselineVolume ? baseline.volume : target.volume;
  let tradedMillionWon = target.tradedMillionWon;
  if (tradedMillionWon === undefined && baseline.tradedMillionWon !== undefined) {
    const deltaVolume = preserveVolume ? 0 : Math.max(0, target.volume - baseline.volume);
    tradedMillionWon = Math.round(baseline.tradedMillionWon + (deltaVolume * target.price) / 1_000_000);
  }
  if (volume === target.volume && tradedMillionWon === target.tradedMillionWon) return target;
  return tradedMillionWon === undefined ? { ...target, volume } : { ...target, volume, tradedMillionWon };
}

function mergeRealtimeQuote(incoming: Quote, previous: Quote | undefined): Quote {
  return previous ? fillMissingDayTotals(incoming, previous, false) : incoming;
}

function backfillFromPolled(existing: Quote, polled: Quote): Quote {
  return fillMissingDayTotals(existing, polled, true);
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
  private readonly listeners = new Map<SymbolCode, Set<() => void>>();
  private readonly primes = new Set<readonly SymbolCode[]>();
  private primeAsked = new Set<SymbolCode>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private scheduled = false;
  private live = true;

  constructor(private readonly deps: { socket: Pick<MarketSocketLike, "setWatch" | "onQuotes"> & Partial<Pick<MarketSocketLike, "watch">>; fetchQuotePages: FetchQuotePages; now?: () => number }) {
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
    for (const code of [...this.rows.keys()]) if (this.rows.delete(code)) this.notify(code);
    if (this.watched.length > 0) {
      this.deps.socket.setWatch(this.watched, venue, this.watchTiers);
      for (const code of this.watched) if (this.serverLimited.has(code)) this.setLimited(code, true);
      this.load(this.watched, 0, false);
    }
    this.loadPrimes();
  }

  clear(): void {
    this.cancelTimers();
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
    for (const code of [...this.rows.keys()]) {
      if (this.rows.delete(code)) this.notify(code);
    }
    this.listeners.clear();
  }

  get(code: SymbolCode): WatchQuote {
    return this.rows.get(code) ?? EMPTY;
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
    const screenerLists: (readonly SymbolCode[])[] = [];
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
      } else if (lease.tier === "screener") {
        screenerLists.push(lease.symbols);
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
    return { lists: [...watchFront, ...watchNormal, ...screenerLists, ...heatmapLists], front, tiers };
  }

  private reconcile(): void {
    this.scheduled = false;
    this.reconcileWatch();
    this.loadPrimes();
  }

  private needsPrime(code: SymbolCode): boolean {
    return !this.entries.has(code) && this.get(code).quote === undefined;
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
      if (this.needsPrime(q.symbol)) this.put(q.symbol, { quote: q, limited: false, stale: true });
    }
  }

  private reconcileWatch(): void {
    const { lists, front, tiers } = this.orderedLists();
    const prevFront = this.frontSymbols;
    this.frontSymbols = front;
    const next = union(lists);
    const newlyFrontStale = this.live
      ? next.filter((c) => front.has(c) && !prevFront.has(c) && this.entries.has(c) && this.get(c).stale && !this.get(c).limited)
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
      const row = this.rows.get(code);
      if (row === undefined) continue;
      if (row.quote === undefined) {
        if (this.rows.delete(code)) this.notify(code);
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

  private load(symbols: readonly SymbolCode[], attempts: number, acceptStale: boolean): void {
    for (const page of this.deps.fetchQuotePages(symbols, this.venue)) void this.loadPage(page, attempts, acceptStale);
  }

  private async loadPage(page: QuotePage, attempts: number, acceptStale: boolean): Promise<void> {
    const asked = new Map(page.symbols.map((c) => [c, this.entries.get(c)] as const));
    const sameEntry = (c: SymbolCode) => asked.has(c) && asked.get(c) === this.entries.get(c);
    let quotes: Quote[];
    try {
      quotes = await page.quotes;
    } catch (e) {
      const now = this.now();
      if (shouldRetry(attempts, e, now)) {
        const needsRetry = (c: SymbolCode) => sameEntry(c) && (this.needsQuote(c, acceptStale) || this.needsBackfill(c));
        if (!page.symbols.some(needsRetry)) return;
        this.after(retryDelay(attempts, e, now), () => {
          const missing = page.symbols.filter(needsRetry);
          if (missing.length > 0) this.load(missing, attempts + 1, acceptStale);
        });
        return;
      }
      if (isRecoverableQuoteError(e)) {
        this.scheduleMissingRecovery(page.symbols, sameEntry, attempts, e, acceptStale, now);
      }
      return;
    }
    this.applyPolled(quotes, sameEntry, acceptStale);
    this.scheduleMissingRecovery(page.symbols, sameEntry, attempts, null, acceptStale, this.now());
  }

  private scheduleMissingRecovery(
    symbols: readonly SymbolCode[],
    sameEntry: (code: SymbolCode) => boolean,
    attempts: number,
    error: unknown,
    acceptStale: boolean,
    now: number,
  ): void {
    const needsEmpty = (c: SymbolCode) => sameEntry(c) && this.get(c).quote === undefined;
    if (!symbols.some(needsEmpty)) return;
    this.after(missingRecoveryDelayMs(attempts, error, now), () => {
      const missing = symbols.filter(needsEmpty);
      if (missing.length > 0) this.load(missing, attempts + 1, acceptStale);
    });
  }

  private needsQuote(code: SymbolCode, acceptStale: boolean): boolean {
    const row = this.get(code);
    return row.quote === undefined || (acceptStale && row.stale);
  }

  private needsBackfill(code: SymbolCode): boolean {
    const q = this.get(code).quote;
    if (q === undefined) return false;
    if (preservesDayVolume(q) && q.volume === 0) return true;
    return q.tradedMillionWon === undefined && !isIndexCode(code);
  }

  private applyPolled(quotes: readonly Quote[], sameEntry: (code: SymbolCode) => boolean, acceptStale: boolean): void {
    for (const q of quotes) {
      if (!sameEntry(q.symbol)) continue;
      const row = this.get(q.symbol);
      if (this.needsQuote(q.symbol, acceptStale)) {
        this.put(q.symbol, { quote: q, limited: row.limited, stale: !this.live || row.limited });
      } else if (row.quote !== undefined) {
        const merged = backfillFromPolled(row.quote, q);
        if (merged !== row.quote) this.put(q.symbol, { quote: merged, limited: row.limited, stale: row.stale });
      }
    }
  }

  private onConnection(connection: Connection): void {
    const nextLive = isLiveConnection(connection);
    if (nextLive === this.live) return;
    this.live = nextLive;
    if (!nextLive) {
      for (const code of this.watched) {
        const row = this.rows.get(code);
        if (row !== undefined && !row.stale) this.put(code, { quote: row.quote, limited: row.limited, stale: true });
      }
      return;
    }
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
      case "quotes":
        if (e.venue !== this.venue) return;
        for (const q of e.quotes) {
          if (!this.entries.has(q.symbol)) continue;
          const row = this.get(q.symbol);
          const quote = mergeRealtimeQuote(q, row.quote);
          this.put(q.symbol, { quote, limited: row.limited, stale: !this.live || row.limited });
        }
        return;
      case "watch_limited": {
        this.serverLimited = new Set(e.symbols);
        const recovered: SymbolCode[] = [];
        for (const code of this.watched) {
          const limited = this.serverLimited.has(code);
          const wasLimited = this.get(code).limited;
          this.setLimited(code, limited);
          if (wasLimited && !limited && this.live && this.frontSymbols.has(code)) recovered.push(code);
        }
        if (recovered.length > 0) this.refresh(recovered);
        return;
      }
      case "resync": {
        this.serverLimited = new Set();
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

  private setLimited(code: SymbolCode, limited: boolean): void {
    const row = this.get(code);
    const stale = limited ? true : row.stale;
    if (row.limited !== limited || row.stale !== stale) this.put(code, { quote: row.quote, limited, stale });
  }

  private put(code: SymbolCode, row: WatchQuote): void {
    this.rows.set(code, row);
    this.notify(code);
  }

  private notify(code: SymbolCode): void {
    for (const l of this.listeners.get(code) ?? []) l();
  }
}
