import type { Bar } from "../api/generated/Bar";
import type { FeedAfterHoursTotals } from "../api/generated/FeedAfterHoursTotals";
import type { FeedBook } from "../api/generated/FeedBook";
import type { FeedBroker } from "../api/generated/FeedBroker";
import type { FeedBrokers } from "../api/generated/FeedBrokers";
import type { FeedProgramRow } from "../api/generated/FeedProgramRow";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { Period } from "../api/generated/Period";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { AfterHoursState } from "../api/generated/contract/AfterHoursState";
import type { BookState } from "../api/generated/contract/BookState";
import type { BrokerRow } from "../api/generated/contract/BrokerRow";
import type { BrokersState } from "../api/generated/contract/BrokersState";
import type { FeedRejectReason } from "../api/generated/contract/FeedRejectReason";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { MinuteBars } from "../api/generated/contract/MinuteBars";
import type { ProgramRow } from "../api/generated/contract/ProgramRow";
import type { TradePrint } from "../api/generated/contract/TradePrint";
import { fetchBarsPage, type SeriesKey } from "../api/bars";
import type { FeedEvent, FeedRequest, SubEvent } from "../api/socket";
import type { HubFeed } from "./client";
import type { HubEvent, StreamRef } from "./protocol";

export interface FeedRoute {
  handles(request: FeedRequest): boolean;
  subscribe(request: FeedRequest, sub: string, handler: (event: FeedEvent) => void): () => void;
}

const seconds = (atMs: number) => Math.floor(atMs / 1000);

export function legacyTrade(print: TradePrint, venue: StreamRef["venue"]): FeedTrade {
  const known = print.venue === "unknown" ? null : print.venue;
  return { t: seconds(print.atMs), price: print.price, qty: print.side === "sell" ? -print.quantity : print.quantity, venue: known ?? (venue === "combined" ? null : venue), strength: null };
}

const levels = (side: BookState["asks"]) => side.map((level) => ({ price: level.price, qty: level.quantity }));

export function legacyBook(book: BookState): FeedBook {
  return { t: seconds(book.atMs), asks: levels(book.asks), bids: levels(book.bids), totalAskQty: book.totalAskQuantity, totalBidQty: book.totalBidQuantity, expected: book.expected ? { price: book.expected.price, qty: book.expected.quantity } : null };
}

export function legacyProgramRow(row: ProgramRow): FeedProgramRow {
  return {
    t: seconds(row.atMs),
    price: row.price,
    sellQty: row.sellQty,
    sellAmount: row.sellAmountMw,
    buyQty: row.buyQty,
    buyAmount: row.buyAmountMw,
    netQty: row.netQty,
    netQtyChange: row.netQtyChange,
    netAmount: row.netAmountMw,
    netAmountChange: row.netAmountChangeMw,
  };
}

const brokerRows = (rows: readonly BrokerRow[]): FeedBroker[] =>
  rows.map((row) => ({ code: row.code, name: row.name, qty: row.cumulativeQty, qtyChange: row.changeQty }));

export function legacyBrokers(brokers: BrokersState): FeedBrokers {
  const result: FeedBrokers = {
    t: seconds(brokers.atMs),
    sells: brokerRows(brokers.sells),
    buys: brokerRows(brokers.buys),
  };
  if (brokers.foreignNet !== null) result.foreignEstNetQty = brokers.foreignNet;
  if (brokers.foreignChange !== null) result.foreignEstNetChange = brokers.foreignChange;
  return result;
}

export function legacyAfterHours(afterHours: AfterHoursState): FeedAfterHoursTotals {
  return { t: seconds(afterHours.atMs), askQty: afterHours.totalAsk, bidQty: afterHours.totalBid };
}

function rejectCode(reason: FeedRejectReason): SubErrorCode {
  switch (reason) {
    case "unknown_symbol":
      return "unknown_symbol";
    case "subscription_limit":
      return "realtime_limit";
    case "unsupported_stream":
      return "bad_request";
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

type HubFeedKind = "trades" | "book" | "program" | "brokers";

export class LegacyFeedEvents {
  private seen = false;
  private down = false;
  private resynced = false;
  private lastBrokersAtMs: number | null = null;

  constructor(
    private readonly sub: string,
    private readonly request: FeedRequest & { kind: HubFeedKind },
    private readonly deliver: (event: FeedEvent) => void,
  ) {}

  receive(event: HubEvent): void {
    switch (event.type) {
      case "subscribed":
        this.deliver({ type: "feed_subscribed", sub: this.sub, kind: this.request.kind });
        this.resynced = this.down;
        if (this.down) this.deliver({ type: "resync" });
        this.down = false;
        return;
      case "rejected":
        return this.deliver({ type: "sub_error", sub: this.sub, code: rejectCode(event.reason) });
      case "link":
        this.down = !event.live;
        return this.deliver(
          event.reason !== undefined
            ? { type: "feed_link", sub: this.sub, live: event.live, at: seconds(event.atMs), reason: event.reason }
            : { type: "feed_link", sub: this.sub, live: event.live, at: seconds(event.atMs) },
        );
      case "cache": {
        const body = event.frame.body;
        if (body.channel === "book") return this.deliver({ type: "feed_book", sub: this.sub, book: legacyBook(body.data) });
        if (body.channel === "after_hours") return this.deliver({ type: "feed_after_hours", sub: this.sub, totals: legacyAfterHours(body.data) });
        if (body.channel === "brokers") {
          if (this.lastBrokersAtMs !== null && body.data.atMs <= this.lastBrokersAtMs) return;
          this.lastBrokersAtMs = body.data.atMs;
          this.seen = true;
          return this.deliver({ type: "feed_brokers", sub: this.sub, brokers: legacyBrokers(body.data) });
        }
        if (body.channel === "trades" || body.channel === "program") this.seen = true;
        return;
      }
      case "frame": {
        const { frame } = event;
        const body = frame.body;
        if (body.channel === "book") return this.deliver({ type: "feed_book", sub: this.sub, book: legacyBook(body.data) });
        if (body.channel === "brokers") {
          this.lastBrokersAtMs = body.data.atMs;
          this.seen = true;
          return this.deliver({ type: "feed_brokers", sub: this.sub, brokers: legacyBrokers(body.data) });
        }
        if (body.channel === "after_hours") return this.deliver({ type: "feed_after_hours", sub: this.sub, totals: legacyAfterHours(body.data) });
        if (body.channel !== "trades" && body.channel !== "program") return;
        if (frame.kind === "snapshot") {
          if (this.seen && !this.resynced) this.deliver({ type: "resync" });
          this.resynced = false;
          this.seen = true;
          return;
        }
        this.seen = true;
        this.resynced = false;
        if (body.channel === "trades") {
          if (body.data.length > 0) this.deliver({ type: "feed_trades", sub: this.sub, seq: frame.sequence, trades: body.data.map((print) => legacyTrade(print, event.stream.venue)) });
          return;
        }
        for (const row of body.data) this.deliver({ type: "feed_program", sub: this.sub, row: legacyProgramRow(row) });
        return;
      }
    }
  }
}

const isHubKind = (request: FeedRequest): request is FeedRequest & { kind: HubFeedKind } =>
  request.kind === "trades" || request.kind === "book" || request.kind === "program" || request.kind === "brokers";

function hubStreamVenue(request: FeedRequest & { kind: HubFeedKind }): StreamRef["venue"] {
  if (request.kind === "program" || request.kind === "brokers") return "combined";
  return request.venue ?? "combined";
}

export function hubFeedRoute(feed: HubFeed): FeedRoute {
  return {
    handles: isHubKind,
    subscribe: (request, sub, handler) => {
      if (!isHubKind(request)) throw new Error(`시세 허브는 ${request.kind}을 싣지 않는다`);
      const events = new LegacyFeedEvents(sub, request, handler);
      const venue = hubStreamVenue(request);
      const stopPrimary = feed.subscribe({ channel: request.kind, venue, symbol: request.symbol }, (event) => events.receive(event));
      if (request.kind !== "book" || venue === "nxt") return stopPrimary;
      const stopAfterHours = feed.subscribe({ channel: "after_hours", venue: "combined", symbol: request.symbol }, (event) => {
        if ((event.type === "frame" || event.type === "cache") && event.frame.body.channel === "after_hours") events.receive(event);
      });
      return () => {
        stopPrimary();
        stopAfterHours();
      };
    },
  };
}

export interface BarRoute {
  handles(key: SeriesKey): boolean;
  subscribe(key: SeriesKey, sub: string, handler: (event: SubEvent) => void): () => void;
}

export const UNSEQUENCED_HUB_BAR = Number.MAX_SAFE_INTEGER;

const MINUTE_PERIODS: Readonly<Partial<Record<Period, number>>> = { "1m": 1, "3m": 3, "5m": 5, "10m": 10, "15m": 15, "30m": 30, "60m": 60 };

export const periodMinutes = (period: Period): number | null => MINUTE_PERIODS[period] ?? null;

const bucketOf = (startMs: number, minutes: number): number => startMs - (startMs % (minutes * 60_000));

function merged(bars: readonly MinuteBar[], bucketMs: number): Bar | null {
  const inside = bars.filter((bar) => bar.startMs >= bucketMs).sort((a, b) => a.startMs - b.startMs);
  const first = inside[0];
  const last = inside.at(-1);
  if (!first || !last) return null;
  return {
    t: seconds(bucketMs),
    o: first.open,
    h: Math.max(...inside.map((bar) => bar.high)),
    l: Math.min(...inside.map((bar) => bar.low)),
    c: last.close,
    v: inside.reduce((sum, bar) => sum + bar.volume, 0),
  };
}

export type MinuteChange = "data" | "restart";

export class MinuteStore {
  readonly minutes = new Map<number, MinuteBar>();
  coveredFromMs: number | null = null;

  apply(kind: "snapshot" | "delta" | "cache", data: MinuteBars): MinuteChange {
    const known = this.coveredFromMs !== null;
    const reset = kind === "snapshot" || this.coveredFromMs !== data.coveredFromMs;
    const restart = known && reset;
    if (reset) this.minutes.clear();
    this.coveredFromMs = data.coveredFromMs;
    for (const bar of data.bars) this.minutes.set(bar.startMs, bar);
    const latest = this.latest();
    if (latest !== null) for (const start of [...this.minutes.keys()]) if (start < latest - MINUTES_KEPT * 60_000) this.minutes.delete(start);
    return restart ? "restart" : "data";
  }

  latest(): number | null {
    let latest: number | null = null;
    for (const start of this.minutes.keys()) if (latest === null || start > latest) latest = start;
    return latest;
  }

  complete(bucketMs: number): boolean {
    return this.coveredFromMs !== null && this.coveredFromMs <= bucketMs;
  }

  bar(bucketMs: number, minutes: number): Bar | null {
    return merged([...this.minutes.values()].filter((bar) => bar.startMs < bucketMs + minutes * 60_000), bucketMs);
  }
}

const MINUTES_KEPT = 120;

export class HubBarEvents {
  private bucketMs: number | null = null;
  private subscribed = false;

  constructor(
    private readonly sub: string,
    private readonly periodMinutes: number,
    private readonly deliver: (event: SubEvent) => void,
  ) {}

  rejected(reason: FeedRejectReason): void {
    this.deliver({ type: "sub_error", sub: this.sub, code: rejectCode(reason) });
  }

  update(store: MinuteStore, change: MinuteChange): void {
    if (change === "restart" && this.subscribed) this.restart();
    const latest = store.latest();
    if (latest === null) return;
    const bucketMs = bucketOf(latest, this.periodMinutes);
    if (!this.subscribed) return this.open(store, bucketMs);
    const previous = this.bucketMs;
    if (previous !== null && previous < bucketMs) {
      if (!store.complete(previous)) {
        this.restart();
        return this.open(store, bucketMs);
      }
      const closed = store.bar(previous, this.periodMinutes);
      if (closed) this.deliver({ type: "confirmed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar: closed });
    }
    this.bucketMs = bucketMs;
    if (!store.complete(bucketMs)) return;
    const bar = store.bar(bucketMs, this.periodMinutes);
    if (bar) this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
  }

  private restart(): void {
    this.subscribed = false;
    this.bucketMs = null;
    this.deliver({ type: "resync" });
  }

  private open(store: MinuteStore, bucketMs: number): void {
    this.subscribed = true;
    this.bucketMs = bucketMs;
    const current = store.complete(bucketMs) ? store.bar(bucketMs, this.periodMinutes) : null;
    this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current });
  }
}

export type DayPeriod = "D" | "W" | "M" | "Q" | "Y";

const DAY_PERIODS: ReadonlySet<Period> = new Set<Period>(["D", "W", "M", "Q", "Y"]);

export const isDayPeriod = (period: Period): period is DayPeriod => DAY_PERIODS.has(period);

const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

const kstDayIndex = (atMs: number): number => Math.floor((atMs + KST_OFFSET_MS) / DAY_MS);

export function periodStartMs(period: DayPeriod, atMs: number): number {
  const day = kstDayIndex(atMs);
  const civil = new Date(day * DAY_MS);
  const year = civil.getUTCFullYear();
  const month = civil.getUTCMonth();
  const startDay = (() => {
    switch (period) {
      case "D":
        return day;
      case "W":
        return day - ((day + 3) % 7);
      case "M":
        return Date.UTC(year, month, 1) / DAY_MS;
      case "Q":
        return Date.UTC(year, month - (month % 3), 1) / DAY_MS;
      case "Y":
        return Date.UTC(year, 0, 1) / DAY_MS;
    }
  })();
  return startDay * DAY_MS - KST_OFFSET_MS;
}

export type FetchSeed = (key: SeriesKey, signal: AbortSignal) => Promise<Bar | null>;

export const fetchCurrentBar: FetchSeed = async (key, signal) => (await fetchBarsPage({ ...key, limit: 1 }, signal)).current;

const SEED_RETRY_MS = 30_000;
const SEED_TIMEOUT_MS = 10_000;

type SharedSeed = (key: SeriesKey) => { readonly bar: Promise<Bar | null>; readonly release: () => void };

function sharedSeeds(fetchSeed: FetchSeed): SharedSeed {
  const inFlight = new Map<string, { bar: Promise<Bar | null>; abort: AbortController; users: number }>();
  return (key) => {
    const id = `${key.symbol}|${key.venue}|${key.period}`;
    let entry = inFlight.get(id);
    if (!entry) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new Error("시드 요청 시간 초과")), SEED_TIMEOUT_MS);
      const bar = fetchSeed(key, abort.signal).finally(() => {
        clearTimeout(timer);
        if (inFlight.get(id) === created) inFlight.delete(id);
      });
      const created = { bar, abort, users: 0 };
      entry = created;
      inFlight.set(id, created);
    }
    const owner = entry;
    owner.users += 1;
    let released = false;
    return {
      bar: owner.bar,
      release: () => {
        if (released) return;
        released = true;
        owner.users -= 1;
        if (owner.users === 0 && inFlight.get(id) === owner) {
          inFlight.delete(id);
          owner.abort.abort(new Error("칸이 닫혔다"));
        }
      },
    };
  };
}

interface Seed {
  readonly anchorMs: number;
  readonly bar: Bar | null;
}

function joined(period: DayPeriod, seed: Seed, minutes: readonly MinuteBar[]): Bar | null {
  const inside = [...minutes].sort((a, b) => a.startMs - b.startMs);
  const first = inside[0];
  const last = inside.at(-1);
  const base = seed.bar;
  if (!base && (!first || !last)) return null;
  const highs = inside.map((bar) => bar.high);
  const lows = inside.map((bar) => bar.low);
  return {
    t: seconds(periodStartMs(period, seed.anchorMs)),
    o: base?.o ?? first!.open,
    h: Math.max(...(base ? [base.h] : []), ...highs),
    l: Math.min(...(base ? [base.l] : []), ...lows),
    c: last?.close ?? base!.c,
    v: (base?.v ?? 0) + inside.reduce((sum, bar) => sum + bar.volume, 0),
  };
}

const sameBar = (a: Bar | null, b: Bar | null): boolean => a === b || (a !== null && b !== null && a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v);

export class HubPeriodEvents {
  private seed: Seed | null = null;
  private fetching = false;
  private retryAtMs = 0;
  private subscribed = false;
  private closed = false;
  private sent: Bar | null = null;
  private store: MinuteStore | null = null;
  private release: (() => void) | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly minutes = new Map<number, MinuteBar>();

  constructor(
    private readonly sub: string,
    private readonly key: SeriesKey & { period: DayPeriod },
    private readonly deliver: (event: SubEvent) => void,
    private readonly seeds: SharedSeed,
    private readonly now: () => number,
  ) {}

  rejected(reason: FeedRejectReason): void {
    this.deliver({ type: "sub_error", sub: this.sub, code: rejectCode(reason) });
  }

  close(): void {
    this.closed = true;
    this.release?.();
    this.release = null;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  update(store: MinuteStore, change: MinuteChange): void {
    this.store = store;
    if (change === "restart") this.restart();
    if (store.coveredFromMs === null) return;
    const seed = this.seed;
    if (seed === null) return this.requestSeed();
    if (store.coveredFromMs > seed.anchorMs) {
      this.restart();
      return this.requestSeed();
    }
    const anchorMinute = seed.anchorMs - (seed.anchorMs % 60_000);
    for (const bar of store.minutes.values()) if (bar.startMs >= anchorMinute) this.minutes.set(bar.startMs, bar);
    this.rollDays();
    const bar = joined(this.key.period, this.seed!, [...this.minutes.values()]);
    if (!this.subscribed) {
      this.subscribed = true;
      this.sent = bar;
      this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current: bar });
      return;
    }
    if (bar && !sameBar(bar, this.sent)) {
      this.sent = bar;
      this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
    }
  }

  private rollDays(): void {
    let seed = this.seed!;
    const latest = this.store?.latest() ?? null;
    if (latest === null || kstDayIndex(latest) <= kstDayIndex(seed.anchorMs)) return;
    for (;;) {
      const seedDay = kstDayIndex(seed.anchorMs);
      const later = [...this.minutes.keys()].filter((start) => kstDayIndex(start) > seedDay);
      if (later.length === 0) break;
      const nextDayMs = (seedDay + 1) * DAY_MS - KST_OFFSET_MS;
      const finished = joined(this.key.period, seed, [...this.minutes.values()].filter((bar) => bar.startMs < nextDayMs));
      for (const start of [...this.minutes.keys()]) if (start < nextDayMs) this.minutes.delete(start);
      const samePeriod = periodStartMs(this.key.period, nextDayMs) === periodStartMs(this.key.period, seed.anchorMs);
      if (!samePeriod && finished) {
        this.deliver({ type: "confirmed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar: finished });
        this.sent = null;
      }
      seed = { anchorMs: nextDayMs, bar: samePeriod ? finished : null };
    }
    this.seed = seed;
  }

  private restart(): void {
    if (this.subscribed) this.deliver({ type: "resync" });
    this.subscribed = false;
    this.seed = null;
    this.sent = null;
    this.minutes.clear();
  }

  private requestSeed(): void {
    const nowMs = this.now();
    if (this.fetching || this.closed) return;
    if (nowMs < this.retryAtMs) return this.retryLater(this.retryAtMs - nowMs);
    const startedAtMs = Math.max(nowMs, this.store?.coveredFromMs ?? nowMs, this.store?.latest() ?? nowMs);
    this.fetching = true;
    const seed = this.seeds(this.key);
    this.release = seed.release;
    seed.bar.then(
      (bar) => {
        this.fetching = false;
        this.release = null;
        if (this.closed) return;
        const fresh = bar !== null && bar.t * 1000 === periodStartMs(this.key.period, startedAtMs);
        this.seed = { anchorMs: startedAtMs, bar: fresh ? bar : null };
        if (this.store) this.update(this.store, "data");
      },
      () => {
        this.fetching = false;
        this.release = null;
        if (this.closed) return;
        this.retryAtMs = this.now() + SEED_RETRY_MS;
        this.retryLater(SEED_RETRY_MS);
      },
    );
  }

  private retryLater(delayMs: number): void {
    if (this.retryTimer !== null || this.closed) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.seed === null) this.requestSeed();
    }, delayMs);
  }
}

interface BarView {
  update(store: MinuteStore, change: MinuteChange): void;
  rejected(reason: FeedRejectReason): void;
  close?(): void;
}

interface SharedMinutes {
  readonly store: MinuteStore;
  readonly views: Set<BarView>;
  readonly stop: () => void;
}

export function hubBarRoute(feed: HubFeed, fetchSeed: FetchSeed = fetchCurrentBar, now: () => number = Date.now): BarRoute {
  const shared = new Map<string, SharedMinutes>();
  const seeds = sharedSeeds(fetchSeed);
  return {
    handles: (key) => key.venue === "combined" && (periodMinutes(key.period) !== null || isDayPeriod(key.period)),
    subscribe: (key, sub, handler) => {
      const minutes = periodMinutes(key.period);
      if ((minutes === null && !isDayPeriod(key.period)) || key.venue !== "combined") throw new Error(`시세 허브는 ${key.venue ?? "지수"} ${key.period} 봉을 싣지 않는다`);
      const ref: StreamRef = { channel: "bars", venue: key.venue, symbol: key.symbol };
      const id = `${ref.venue}|${ref.symbol}`;
      let entry = shared.get(id);
      if (!entry) {
        const store = new MinuteStore();
        const views = new Set<BarView>();
        const stop = feed.subscribe(ref, (event) => {
          if (event.type === "rejected") for (const view of [...views]) view.rejected(event.reason);
          if ((event.type !== "frame" && event.type !== "cache") || event.frame.body.channel !== "bars") return;
          const change = store.apply(event.type === "cache" ? "cache" : event.frame.kind, event.frame.body.data);
          for (const view of [...views]) view.update(store, change);
        });
        entry = { store, views, stop };
        shared.set(id, entry);
      }
      const period = key.period;
      const view: BarView = isDayPeriod(period) ? new HubPeriodEvents(sub, { ...key, period }, handler, seeds, now) : new HubBarEvents(sub, minutes ?? 1, handler);
      entry.views.add(view);
      view.update(entry.store, "data");
      const owner = entry;
      return () => {
        view.close?.();
        if (!owner.views.delete(view) || owner.views.size > 0) return;
        owner.stop();
        shared.delete(id);
      };
    },
  };
}
