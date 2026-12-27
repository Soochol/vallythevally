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
import { effectiveRegularHours, fetchBarsPage, seriesKeyId, type SeriesKey } from "../api/bars";
import type { BarsPage } from "../api/generated/BarsPage";
import { originOf } from "../api/savedSource";
import { useServerCalendarStore } from "../api/serverMode";
import { wallNow } from "../api/serverClock";
import { barClosesAt, sameBar } from "../lib/barClose";
import { BarCloser, type BarCloserOutput } from "./barCloser";
import { type PastBars, serverPastBars } from "./direct/pastBars";
import type { FeedEvent, FeedRequest, SubEvent } from "./marketSocket";
import type { HubFeed } from "./client";
import { AppendLog, AppendReader } from "./appendLog";
import { MAX_MINUTE_BARS } from "./frame";
import { reportRelayLimits } from "./relayLimitReporting";
import { KST_OFFSET_SECONDS, kstBucketStartMs } from "../lib/kst";
import { type TradingHoursByDate, tradingHoursForTime } from "../lib/marketSession";
import { minutePeriodMinutes } from "../lib/symbol";
import { isRegularHours } from "../lib/time";
import { RECENT_PRINTS, RECENT_PROGRAM_ROWS, type FeedGapCause, type HubEvent, type HubFrameKind, type StreamRef } from "./protocol";

export interface FeedRoute {
  handles(request: FeedRequest): boolean;
  subscribe(request: FeedRequest, sub: string, handler: (event: FeedEvent) => void, continuity?: FeedContinuity): () => void;
}

const seconds = (atMs: number) => Math.floor(atMs / 1000);

export function legacyTrade(print: TradePrint, venue: StreamRef["venue"]): FeedTrade {
  const known = print.venue === "unknown" ? null : print.venue;
  const strength = print.strengthCenti !== undefined ? print.strengthCenti / 100 : null;
  return {
    t: seconds(print.atMs),
    price: print.price,
    qty: print.side === "sell" ? -print.quantity : print.quantity,
    venue: known ?? (venue === "combined" ? null : venue),
    strength,
    ...(print.sameTimeRatioCenti !== undefined ? { sameTimeRatio: print.sameTimeRatioCenti / 100 } : {}),
  };
}

const levels = (side: BookState["asks"]) => side.map((level) => ({ price: level.price, qty: level.quantity }));

export function legacyBook(book: BookState): FeedBook {
  return {
    t: seconds(book.atMs),
    asks: levels(book.asks),
    bids: levels(book.bids),
    totalAskQty: book.totalAskQuantity,
    totalBidQty: book.totalBidQuantity,
    expected: book.expected ? { price: book.expected.price, qty: book.expected.quantity } : null,
    ...(book.extractedRange !== undefined ? { extractedRange: book.extractedRange } : {}),
  };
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
    case "not_collected":
      return "realtime_limit";
    case "unsupported_stream":
      return "bad_request";
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

export type SnapshotRecovery<T> =
  | { readonly kind: "recovered"; readonly missing: readonly T[] }
  | { readonly kind: "gap" };

export function recoverAppendSnapshot<T>(
  seen: readonly T[],
  incoming: readonly T[],
  equals: (a: T, b: T) => boolean,
  capacity: number,
): SnapshotRecovery<T> {
  if (seen.length === 0) {
    if (incoming.length === 0) return { kind: "recovered", missing: [] };
    if (incoming.length < capacity) return { kind: "recovered", missing: incoming };
    return { kind: "gap" };
  }
  if (incoming.length === 0) return { kind: "gap" };
  const maxOverlap = Math.min(seen.length, incoming.length);
  for (let k = maxOverlap; k >= 1; k--) {
    let matched = true;
    const seenStart = seen.length - k;
    for (let i = 0; i < k; i++) {
      if (!equals(seen[seenStart + i]!, incoming[i]!)) {
        matched = false;
        break;
      }
    }
    if (matched) return { kind: "recovered", missing: incoming.slice(k) };
  }
  if (seen.length < incoming.length) {
    const maxOffset = incoming.length - seen.length;
    for (let offset = 1; offset <= maxOffset; offset++) {
      let matched = true;
      for (let i = 0; i < seen.length; i++) {
        if (!equals(seen[i]!, incoming[offset + i]!)) {
          matched = false;
          break;
        }
      }
      if (matched) return { kind: "recovered", missing: incoming.slice(offset + seen.length) };
    }
  }
  return { kind: "gap" };
}

function sameTradePrint(a: TradePrint, b: TradePrint): boolean {
  return (
    a.atMs === b.atMs &&
    a.price === b.price &&
    a.quantity === b.quantity &&
    a.side === b.side &&
    a.venue === b.venue &&
    a.strengthCenti === b.strengthCenti &&
    a.sameTimeRatioCenti === b.sameTimeRatioCenti
  );
}

function sameProgramRow(a: ProgramRow, b: ProgramRow): boolean {
  return (
    a.atMs === b.atMs &&
    a.price === b.price &&
    a.sellQty === b.sellQty &&
    a.sellAmountMw === b.sellAmountMw &&
    a.buyQty === b.buyQty &&
    a.buyAmountMw === b.buyAmountMw &&
    a.netQty === b.netQty &&
    a.netQtyChange === b.netQtyChange &&
    a.netAmountMw === b.netAmountMw &&
    a.netAmountChangeMw === b.netAmountChangeMw
  );
}

type HubFeedKind = "trades" | "book" | "program" | "brokers";

export class FeedContinuity {
  readonly trades: AppendLog<TradePrint>;
  readonly program: AppendLog<ProgramRow>;

  constructor(openedAtMs: number) {
    this.trades = new AppendLog(RECENT_PRINTS, sameTradePrint, openedAtMs);
    this.program = new AppendLog(RECENT_PROGRAM_ROWS, sameProgramRow, openedAtMs);
  }
}

export class LegacyFeedEvents {
  private seen: boolean;
  private rejected = false;
  private downCause: FeedGapCause | null = null;
  private resynced = false;
  private lastBookAtMs: number | null = null;
  private lastBrokersAtMs: number | null = null;
  private tradesVenue: StreamRef["venue"] = "combined";
  private sequence = 0;
  private trades: AppendReader<TradePrint> | null = null;
  private program: AppendReader<ProgramRow> | null = null;

  constructor(
    private readonly sub: string,
    private readonly request: FeedRequest & { kind: HubFeedKind },
    private readonly deliver: (event: FeedEvent) => void,
    private readonly continuity: FeedContinuity = new FeedContinuity(0),
  ) {
    const gap = (): void => this.reportGap();
    if (request.kind === "trades") this.trades = new AppendReader(continuity.trades, { emit: (prints) => this.emitTrades(prints), gap });
    if (request.kind === "program") this.program = new AppendReader(continuity.program, { emit: (rows) => this.emitProgram(rows), gap });
    this.seen = (this.trades ?? this.program)?.isJoining ?? false;
  }

  close(): void {
    const interrupted = this.downCause !== null || this.rejected;
    this.trades?.close(interrupted);
    this.program?.close(interrupted);
  }

  receive(event: HubEvent): void {
    switch (event.type) {
      case "subscribed": {
        this.rejected = false;
        this.deliver({ type: "feed_subscribed", sub: this.sub, kind: this.request.kind });
        const cause = this.downCause;
        this.resynced = cause !== null;
        if (cause !== null) this.deliver({ type: "resync", cause });
        this.downCause = null;
        return;
      }
      case "rejected":
        this.rejected = true;
        return this.deliver({ type: "sub_error", sub: this.sub, code: rejectCode(event.reason) });
      case "link": {
        if (event.live) {
          this.downCause = null;
          return this.deliver({
            type: "feed_link",
            sub: this.sub,
            live: true,
            at: seconds(event.atMs),
            ...(event.reason !== undefined ? { reason: event.reason } : {}),
          });
        }
        const cause = event.cause ?? "source_interrupted";
        this.downCause = cause;
        return this.deliver({
          type: "feed_link",
          sub: this.sub,
          live: false,
          at: seconds(event.atMs),
          ...(event.reason !== undefined ? { reason: event.reason } : {}),
          cause,
        });
      }
      case "frame": {
        const { frame } = event;
        const body = frame.body;
        if (body.channel === "book") {
          if (frame.kind === "cache" && this.lastBookAtMs !== null && body.data.atMs <= this.lastBookAtMs) return;
          this.lastBookAtMs = body.data.atMs;
          return this.deliver({ type: "feed_book", sub: this.sub, book: legacyBook(body.data) });
        }
        if (body.channel === "after_hours") return this.deliver({ type: "feed_after_hours", sub: this.sub, totals: legacyAfterHours(body.data) });
        if (body.channel === "brokers") {
          if (frame.kind === "cache" && this.lastBrokersAtMs !== null && body.data.atMs <= this.lastBrokersAtMs) return;
          this.lastBrokersAtMs = body.data.atMs;
          return this.deliver({ type: "feed_brokers", sub: this.sub, brokers: legacyBrokers(body.data) });
        }
        if (body.channel === "trades" && this.trades !== null) {
          this.tradesVenue = event.stream.venue;
          this.sequence = frame.sequence;
          return this.receiveAppend(this.trades, this.continuity.trades, frame.kind, body.data);
        }
        if (body.channel === "program" && this.program !== null) return this.receiveAppend(this.program, this.continuity.program, frame.kind, body.data);
        return;
      }
    }
  }

  private emitTrades(prints: readonly TradePrint[]): void {
    this.deliver({ type: "feed_trades", sub: this.sub, seq: this.sequence, trades: prints.map((print) => legacyTrade(print, this.tradesVenue)) });
  }

  private emitProgram(rows: readonly ProgramRow[]): void {
    for (const row of rows) this.deliver({ type: "feed_program", sub: this.sub, row: legacyProgramRow(row) });
  }

  private reportGap(): void {
    if (!this.resynced) this.deliver({ type: "resync", cause: "snapshot_resync" });
    this.resynced = false;
  }

  private receiveAppend<T extends { readonly atMs: number }>(reader: AppendReader<T>, log: AppendLog<T>, kind: HubFrameKind, data: readonly T[]): void {
    if (reader.isJoining || kind === "delta") {
      this.seen = true;
      reader.receive(kind, data);
      if (kind === "delta") this.resynced = false;
      return;
    }
    if (kind === "cache") {
      if (!this.seen) log.shown.pushMany(data);
      this.seen = true;
      return;
    }
    if (!this.seen) {
      log.shown.pushMany(data);
      this.seen = true;
      this.resynced = false;
      return;
    }
    const recovery = recoverAppendSnapshot(log.shown.toArray(), data, log.equals, log.shown.capacity);
    if (recovery.kind === "recovered") {
      if (recovery.missing.length > 0) reader.receive("delta", recovery.missing);
      this.resynced = false;
      return;
    }
    log.shown.clear();
    log.shown.pushMany(data);
    this.reportGap();
  }
}

const isHubKind = (request: FeedRequest): request is FeedRequest & { kind: HubFeedKind } =>
  request.kind === "trades" || request.kind === "book" || request.kind === "program" || request.kind === "brokers";

function hubStreamVenue(request: FeedRequest & { kind: HubFeedKind }): StreamRef["venue"] {
  if (request.kind === "program" || request.kind === "brokers") return "combined";
  return request.venue ?? "combined";
}

export function hubFeedRoute(hubFeed: Pick<HubFeed, "subscribe">): FeedRoute {
  const feed = reportRelayLimits(hubFeed);
  return {
    handles: isHubKind,
    subscribe: (request, sub, handler, continuity) => {
      if (!isHubKind(request)) throw new Error(`시세 허브는 ${request.kind}을 싣지 않는다`);
      const events = new LegacyFeedEvents(sub, request, handler, continuity);
      const venue = hubStreamVenue(request);
      const stopPrimary = feed.subscribe({ channel: request.kind, venue, symbol: request.symbol }, (event) => events.receive(event));
      if (request.kind !== "book" || venue === "nxt") {
        return () => {
          stopPrimary();
          events.close();
        };
      }
      const stopAfterHours = feed.subscribe({ channel: "after_hours", venue: "combined", symbol: request.symbol }, (event) => {
        if (event.type === "frame" && event.frame.body.channel === "after_hours") events.receive(event);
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

const KST_OFFSET_MS = KST_OFFSET_SECONDS * 1000;
const DAY_MS = 86_400_000;

export const bucketOf = kstBucketStartMs;

export interface MinuteApplyResult {
  readonly change: MinuteChange;
  readonly evicted: readonly MinuteBar[];
}

export class MinuteStore {
  readonly minutes = new Map<number, MinuteBar>();
  coveredFromMs: number | null = null;
  retainedFromMs: number | null = null;
  private latestStartMs: number | null = null;

  apply(kind: HubFrameKind, data: MinuteBars): MinuteApplyResult {
    const known = this.coveredFromMs !== null;
    const reset = kind === "snapshot" || this.coveredFromMs !== data.coveredFromMs;
    const restart = known && reset;
    if (reset) {
      this.minutes.clear();
      this.latestStartMs = null;
      this.retainedFromMs = null;
    }
    this.coveredFromMs = data.coveredFromMs;
    let earliestStartMs: number | null = null;
    for (const bar of data.bars) {
      this.minutes.set(bar.startMs, bar);
      if (this.latestStartMs === null || bar.startMs > this.latestStartMs) this.latestStartMs = bar.startMs;
      if (earliestStartMs === null || bar.startMs < earliestStartMs) earliestStartMs = bar.startMs;
    }
    if (reset) {
      this.retainedFromMs = data.bars.length >= MAX_MINUTE_BARS && earliestStartMs !== null && earliestStartMs > data.coveredFromMs
        ? earliestStartMs
        : data.coveredFromMs;
    }
    const evicted: MinuteBar[] = [];
    if (this.latestStartMs !== null) {
      const cutoff = this.latestStartMs - MINUTES_KEPT * 60_000;
      for (const [start, bar] of this.minutes) {
        if (start < cutoff) {
          this.minutes.delete(start);
          evicted.push(bar);
          const nextRetained = bar.startMs + 60_000;
          this.retainedFromMs = this.retainedFromMs === null ? nextRetained : Math.max(this.retainedFromMs, nextRetained);
        }
      }
    }
    return { change: restart ? "restart" : "data", evicted };
  }

  latest(): number | null {
    return this.latestStartMs;
  }

  complete(bucketMs: number): boolean {
    return this.retainedFromMs !== null && this.retainedFromMs <= bucketMs;
  }

  tradedBuckets(fromMs: number, untilMs: number, minutes: number): number[] {
    const buckets = new Set<number>();
    for (const start of this.minutes.keys()) {
      if (start >= fromMs && start < untilMs) buckets.add(bucketOf(start, minutes));
    }
    return [...buckets].sort((a, b) => a - b);
  }

  bar(bucketMs: number, minutes: number): Bar | null {
    const endMs = bucketMs + minutes * 60_000;
    let first: MinuteBar | null = null;
    let last: MinuteBar | null = null;
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    for (const bar of this.minutes.values()) {
      if (bar.startMs < bucketMs || bar.startMs >= endMs) continue;
      if (first === null || bar.startMs < first.startMs) first = bar;
      if (last === null || bar.startMs > last.startMs) last = bar;
      if (bar.high > high) high = bar.high;
      if (bar.low < low) low = bar.low;
      volume += bar.volume;
    }
    if (first === null || last === null) return null;
    return { t: seconds(bucketMs), o: first.open, h: high, l: low, c: last.close, v: volume };
  }
}

export type MinuteChange = "data" | "restart";

const MINUTES_KEPT = 480;

export class LinkGaps {
  private readonly spans: { readonly fromMs: number; untilMs: number }[] = [];

  lost(atMs: number): void {
    if (this.spans.at(-1)?.untilMs === Number.POSITIVE_INFINITY) return;
    while (this.spans.length > 0 && this.spans[0]!.untilMs < atMs - MINUTES_KEPT * 60_000) this.spans.shift();
    this.spans.push({ fromMs: atMs, untilMs: Number.POSITIVE_INFINITY });
  }

  restored(atMs: number): void {
    const open = this.spans.at(-1);
    if (open?.untilMs === Number.POSITIVE_INFINITY) open.untilMs = atMs;
  }

  touches(fromMs: number, untilMs: number): boolean {
    return this.spans.some((span) => span.fromMs < untilMs && span.untilMs > fromMs);
  }
}

const barOutput = (sub: string, deliver: (event: SubEvent) => void): BarCloserOutput => ({
  confirmed: (bar, complete) => deliver({ type: "confirmed", sub, seq: UNSEQUENCED_HUB_BAR, bar, ...(complete ? {} : { incomplete: true }) }),
  replaced: (from) => deliver({ type: "reload", sub, seq: UNSEQUENCED_HUB_BAR, reason: "replaced", from }),
});

class BarSubDelivery {
  private opened = false;
  private needSubscribed = true;

  constructor(
    private readonly sub: string,
    private readonly deliver: (event: SubEvent) => void,
  ) {}

  get isOpened(): boolean {
    return this.opened;
  }

  subscribed(): void {
    if (!this.needSubscribed) return;
    this.needSubscribed = false;
    this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current: null });
  }

  rejected(reason: FeedRejectReason): void {
    this.needSubscribed = true;
    this.deliver({ type: "sub_error", sub: this.sub, code: rejectCode(reason) });
  }

  open(current: Bar | null): void {
    const sendSubscribed = this.needSubscribed;
    this.opened = true;
    this.needSubscribed = false;
    if (sendSubscribed) {
      this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current });
      return;
    }
    if (current !== null) this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar: current });
  }

  restart(): void {
    if (!this.opened) return;
    this.opened = false;
    this.needSubscribed = true;
    this.deliver({ type: "resync" });
  }
}

interface MinuteSeed {
  readonly bucketMs: number;
  readonly bar: Bar | null;
  readonly countedVolume: number;
}

function addLive(seed: MinuteSeed, live: Bar | null): Bar | null {
  const base = seed.bar;
  if (base === null || live === null) return base ?? live;
  return { t: base.t, o: base.o, h: Math.max(base.h, live.h), l: Math.min(base.l, live.l), c: live.c, v: base.v + Math.max(0, live.v - seed.countedVolume) };
}

export class HubBarEvents {
  private bucketMs: number | null = null;
  private readonly delivery: BarSubDelivery;
  private seed: MinuteSeed | null = null;
  private inFlight: AbortController | null = null;
  private retryAtMs = 0;
  private store: MinuteStore | null = null;
  private readonly closer: BarCloser;

  constructor(
    private readonly sub: string,
    private readonly key: SeriesKey,
    private readonly periodMinutes: number,
    private readonly deliver: (event: SubEvent) => void,
    private readonly past: PastBars,
    private readonly now: () => number,
    wall: () => number = now,
    private readonly gaps: LinkGaps = new LinkGaps(),
  ) {
    this.delivery = new BarSubDelivery(sub, deliver);
    this.closer = new BarCloser(key, past, wall, barOutput(sub, deliver));
  }

  subscribed(): void {
    this.delivery.subscribed();
  }

  close(): void {
    this.cancelSeed();
    this.closer.reset();
  }

  private cancelSeed(): void {
    const abort = this.inFlight;
    this.inFlight = null;
    abort?.abort(new Error("칸이 닫혔다"));
  }

  rejected(reason: FeedRejectReason): void {
    this.delivery.rejected(reason);
  }

  update(store: MinuteStore, change: MinuteChange): void {
    this.store = store;
    if (change === "restart") {
      this.close();
      this.seed = null;
    }
    this.advance(store, change);
    this.requestSeed(store);
  }

  private knows(store: MinuteStore, bucketMs: number): boolean {
    return store.complete(bucketMs) || this.seed?.bucketMs === bucketMs;
  }

  private barOf(store: MinuteStore, bucketMs: number): Bar | null {
    const live = store.bar(bucketMs, this.periodMinutes);
    return !store.complete(bucketMs) && this.seed?.bucketMs === bucketMs ? addLive(this.seed, live) : live;
  }

  private requestSeed(store: MinuteStore): void {
    const { bucketMs } = this;
    const { coveredFromMs } = store;
    if (bucketMs === null || coveredFromMs === null || this.knows(store, bucketMs) || this.inFlight !== null || this.now() < this.retryAtMs) return;
    const seenVolume = store.bar(bucketMs, this.periodMinutes)?.v ?? 0;
    const abort = new AbortController();
    this.inFlight = abort;
    const settle = (page: BarsPage | null): void => {
      clearTimeout(timer);
      if (this.inFlight !== abort) return;
      this.inFlight = null;
      if (page === null || originOf(page) === "saved") {
        this.retryAtMs = this.now() + SEED_RETRY_MS;
        return;
      }
      const bar = [page.current, page.bars.at(-1)].find((held) => held != null && held.t * 1000 === bucketMs) ?? null;
      const asOfMs = page.asOf == null ? this.now() : page.asOf * 1000;
      this.seed = { bucketMs, bar, countedVolume: asOfMs < coveredFromMs ? 0 : seenVolume };
      this.update(store, "data");
    };
    const timer = setTimeout(() => {
      settle(null);
      abort.abort(new Error("봉 씨앗 요청 시간 초과"));
    }, SEED_TIMEOUT_MS);
    this.past({ ...this.key, limit: 1 }, abort.signal).then(settle, () => settle(null));
  }

  private advance(store: MinuteStore, change: MinuteChange): void {
    if (change === "restart" && this.delivery.isOpened) this.restart();
    const latest = store.latest();
    if (latest === null) return;
    const bucketMs = bucketOf(latest, this.periodMinutes);
    if (!this.delivery.isOpened) return this.open(store, bucketMs);
    const previous = this.bucketMs;
    if (previous !== null && previous < bucketMs) {
      if (!this.closer.delivered(seconds(previous))) {
        if (!this.knows(store, previous)) {
          this.restart();
          return this.open(store, bucketMs);
        }
        this.settleBucket(store, previous);
      }
      for (const passed of store.tradedBuckets(previous + this.periodMinutes * 60_000, bucketMs, this.periodMinutes)) {
        const bar = store.bar(passed, this.periodMinutes);
        if (bar) this.closer.close(bar.t, bar, this.whole(store, passed));
      }
    }
    this.bucketMs = bucketMs;
    this.recheckClosed(store);
    if (this.closer.has(seconds(bucketMs))) return;
    const bar = this.knows(store, bucketMs) ? this.barOf(store, bucketMs) : null;
    if (bar) this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
    this.armClose();
  }

  private settleBucket(store: MinuteStore, bucketMs: number): void {
    const bar = this.knows(store, bucketMs) ? this.barOf(store, bucketMs) : null;
    this.closer.close(seconds(bucketMs), bar, this.whole(store, bucketMs));
  }

  private whole(store: MinuteStore, bucketMs: number): boolean {
    return store.complete(bucketMs) && !this.gaps.touches(bucketMs, barClosesAt(seconds(bucketMs), this.key.period) * 1000);
  }

  private recheckClosed(store: MinuteStore): void {
    const t = this.closer.newestT;
    if (t !== null && this.knows(store, t * 1000)) this.settleBucket(store, t * 1000);
  }

  private armClose(): void {
    const bucketMs = this.bucketMs;
    if (bucketMs === null) return;
    this.closer.arm(seconds(bucketMs), () => {
      if (this.store !== null) this.settleBucket(this.store, bucketMs);
    });
  }

  private restart(): void {
    this.delivery.restart();
    this.closer.reset();
    this.bucketMs = null;
  }

  private open(store: MinuteStore, bucketMs: number): void {
    this.bucketMs = bucketMs;
    const current = this.knows(store, bucketMs) ? this.barOf(store, bucketMs) : null;
    this.delivery.open(current);
    this.armClose();
  }
}

export type DayPeriod = "D" | "W" | "M" | "Q" | "Y";

const DAY_PERIODS: ReadonlySet<Period> = new Set<Period>(["D", "W", "M", "Q", "Y"]);

export const isDayPeriod = (period: Period): period is DayPeriod => DAY_PERIODS.has(period);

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
    const id = seriesKeyId(key);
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

interface OhlcvFold {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
  readonly traded: number;
}

function combinePeriodBar(period: DayPeriod, seed: Seed, closed: OhlcvFold | null, tail: MinuteBar | null): Bar | null {
  const base = seed.bar;
  if (base === null && closed === null && tail === null) return null;
  let high = base !== null ? base.h : -Infinity;
  let low = base !== null ? base.l : Infinity;
  if (closed !== null) {
    if (closed.high > high) high = closed.high;
    if (closed.low < low) low = closed.low;
  }
  if (tail !== null) {
    if (tail.high > high) high = tail.high;
    if (tail.low < low) low = tail.low;
  }
  return {
    t: seconds(periodStartMs(period, seed.anchorMs)),
    o: base?.o ?? closed?.open ?? tail!.open,
    h: high,
    l: low,
    c: tail?.close ?? closed?.close ?? base!.c,
    v: (base?.v ?? 0) + (closed?.volume ?? 0) + (tail?.volume ?? 0),
    ...(base?.a === undefined ? {} : { a: Math.round(base.a + (closed?.traded ?? 0) + (tail === null ? 0 : tail.close * tail.volume)) }),
  };
}

function foldOhlcv(acc: OhlcvFold | null, bar: MinuteBar): OhlcvFold {
  return acc === null
    ? { open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume, traded: bar.close * bar.volume }
    : {
        open: acc.open,
        high: Math.max(acc.high, bar.high),
        low: Math.min(acc.low, bar.low),
        close: bar.close,
        volume: acc.volume + bar.volume,
        traded: acc.traded + bar.close * bar.volume,
      };
}
function isAscendingMinutes(bars: readonly MinuteBar[]): boolean {
  for (let i = 1; i < bars.length; i++) {
    if (bars[i]!.startMs < bars[i - 1]!.startMs) return false;
  }
  return true;
}

export class HubPeriodEvents {
  private seed: Seed | null = null;
  private foldedSeed: Seed | null = null;
  private fetching = false;
  private retryAtMs = 0;
  private readonly delivery: BarSubDelivery;
  private disposed = false;
  private readonly closer: BarCloser;
  private sent: Bar | null = null;
  private store: MinuteStore | null = null;
  private release: (() => void) | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private frozenMinutes: OhlcvFold | null = null;
  private frozenUntilMs = -1;
  private closedMinutes: OhlcvFold | null = null;
  private closedUntilMs = -1;
  private tail: MinuteBar | null = null;

  constructor(
    private readonly sub: string,
    private readonly key: SeriesKey & { period: DayPeriod },
    private readonly deliver: (event: SubEvent) => void,
    private readonly seeds: SharedSeed,
    private readonly now: () => number,
    past: PastBars,
    wall: () => number = now,
  ) {
    this.delivery = new BarSubDelivery(sub, deliver);
    this.closer = new BarCloser(key, past, wall, barOutput(sub, deliver));
  }

  subscribed(): void {
    this.delivery.subscribed();
  }

  rejected(reason: FeedRejectReason): void {
    this.delivery.rejected(reason);
  }

  close(): void {
    this.disposed = true;
    this.closer.reset();
    this.release?.();
    this.release = null;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  update(store: MinuteStore, change: MinuteChange, incomingBars?: readonly MinuteBar[], evictedBars?: readonly MinuteBar[]): void {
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
    if (evictedBars && evictedBars.length > 0 && this.foldedSeed === seed) {
      const orderedEvicted = evictedBars.length > 1 && !isAscendingMinutes(evictedBars)
        ? [...evictedBars].sort((a, b) => a.startMs - b.startMs)
        : evictedBars;
      const seedDay = kstDayIndex(seed.anchorMs);
      for (const bar of orderedEvicted) {
        if (bar.startMs >= anchorMinute && bar.startMs > this.frozenUntilMs && kstDayIndex(bar.startMs) === seedDay) {
          this.frozenMinutes = foldOhlcv(this.frozenMinutes, bar);
          this.frozenUntilMs = bar.startMs;
        }
      }
    }
    if (this.foldedSeed !== seed || incomingBars === undefined) {
      this.refoldFromStore(store, anchorMinute);
    } else if (incomingBars.length === 1) {
      const incoming = incomingBars[0]!;
      if (incoming.startMs >= anchorMinute && incoming.startMs <= this.closedUntilMs && incoming.startMs > this.frozenUntilMs) {
        this.refoldFromStore(store, anchorMinute);
      } else {
        this.foldMinute(incoming, anchorMinute);
      }
    } else if (incomingBars.length > 1) {
      const ordered = isAscendingMinutes(incomingBars) ? incomingBars : [...incomingBars].sort((a, b) => a.startMs - b.startMs);
      const needsRefold = ordered.some((b) => b.startMs >= anchorMinute && b.startMs <= this.closedUntilMs && b.startMs > this.frozenUntilMs);
      if (needsRefold) {
        this.refoldFromStore(store, anchorMinute);
      } else {
        for (const incoming of ordered) this.foldMinute(incoming, anchorMinute);
      }
    }
    this.send(combinePeriodBar(this.key.period, this.seed!, this.closedMinutes, this.tail));
    this.watchClose();
  }

  private send(bar: Bar | null): void {
    if (!this.delivery.isOpened) {
      this.sent = bar;
      this.delivery.open(bar);
      return;
    }
    if (bar && !this.closer.has(bar.t) && !sameBar(bar, this.sent)) {
      this.sent = bar;
      this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
    }
  }

  private watchClose(): void {
    const { seed } = this;
    if (seed === null) return;
    const t = seconds(periodStartMs(this.key.period, seed.anchorMs));
    const settle = (): void => {
      const bar = this.seed === null ? null : combinePeriodBar(this.key.period, this.seed, this.closedMinutes, this.tail);
      if (bar?.t === t) this.closer.close(t, bar, false);
    };
    if (this.closer.has(t)) settle();
    else if (this.sent?.t === t) this.closer.arm(t, settle);
  }

  private refoldFromStore(store: MinuteStore, anchorMinute: number): void {
    this.closedMinutes = this.frozenMinutes;
    this.closedUntilMs = this.frozenUntilMs;
    this.tail = null;
    this.foldedSeed = this.seed;
    const minStart = Math.max(anchorMinute, this.frozenUntilMs + 1);
    const initial: MinuteBar[] = [];
    for (const bar of store.minutes.values()) {
      if (bar.startMs >= minStart) initial.push(bar);
    }
    initial.sort((a, b) => a.startMs - b.startMs);
    for (const bar of initial) this.foldMinute(bar, anchorMinute);
  }

  private foldMinute(bar: MinuteBar, anchorMinute: number): void {
    if (bar.startMs < anchorMinute || bar.startMs <= this.closedUntilMs) return;
    const barDay = kstDayIndex(bar.startMs);
    if (barDay > kstDayIndex(this.seed!.anchorMs)) {
      this.advanceToDay(barDay);
    }
    if (this.tail === null) {
      this.tail = bar;
      return;
    }
    if (bar.startMs === this.tail.startMs) {
      this.tail = bar;
      return;
    }
    const prev = this.tail;
    this.closedMinutes = foldOhlcv(this.closedMinutes, prev);
    this.closedUntilMs = prev.startMs;
    this.tail = bar;
  }

  private advanceToDay(targetDay: number): void {
    let seed = this.seed!;
    while (kstDayIndex(seed.anchorMs) < targetDay) {
      const seedDay = kstDayIndex(seed.anchorMs);
      const nextDayMs = (seedDay + 1) * DAY_MS - KST_OFFSET_MS;
      const finished = combinePeriodBar(this.key.period, seed, this.closedMinutes, this.tail);
      const samePeriod = periodStartMs(this.key.period, nextDayMs) === periodStartMs(this.key.period, seed.anchorMs);
      if (!samePeriod && finished) {
        this.closer.close(finished.t, finished, false);
        this.sent = null;
      }
      seed = { anchorMs: nextDayMs, bar: samePeriod ? finished : null };
      this.frozenMinutes = null;
      this.frozenUntilMs = -1;
      this.closedMinutes = null;
      this.closedUntilMs = -1;
      this.tail = null;
    }
    this.seed = seed;
    this.foldedSeed = seed;
  }

  private restart(): void {
    this.delivery.restart();
    this.closer.reset();
    this.seed = null;
    this.foldedSeed = null;
    this.sent = null;
    this.frozenMinutes = null;
    this.frozenUntilMs = -1;
    this.closedMinutes = null;
    this.closedUntilMs = -1;
    this.tail = null;
  }

  private requestSeed(): void {
    const nowMs = this.now();
    if (this.fetching || this.disposed) return;
    if (nowMs < this.retryAtMs) return this.retryLater(this.retryAtMs - nowMs);
    const startedAtMs = Math.max(nowMs, this.store?.coveredFromMs ?? nowMs, this.store?.latest() ?? nowMs);
    this.fetching = true;
    const seed = this.seeds(this.key);
    this.release = seed.release;
    seed.bar.then(
      (bar) => {
        this.fetching = false;
        this.release = null;
        if (this.disposed) return;
        const fresh = bar !== null && bar.t * 1000 === periodStartMs(this.key.period, startedAtMs);
        this.seed = { anchorMs: startedAtMs, bar: fresh ? bar : null };
        if (this.store) this.update(this.store, "data");
      },
      () => {
        this.fetching = false;
        this.release = null;
        if (this.disposed) return;
        this.retryAtMs = this.now() + SEED_RETRY_MS;
        this.retryLater(SEED_RETRY_MS);
      },
    );
  }

  private retryLater(delayMs: number): void {
    if (this.retryTimer !== null || this.disposed) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.seed === null) this.requestSeed();
    }, delayMs);
  }
}

export const combinedBarsOnly = (route: BarRoute): BarRoute => ({
  handles: (key) => key.venue === "combined" && route.handles(key),
  subscribe: (key, sub, handler) => route.subscribe(key, sub, handler),
});

interface BarView {
  subscribed(): void;
  update(store: MinuteStore, change: MinuteChange, incomingBars?: readonly MinuteBar[], evictedBars?: readonly MinuteBar[]): void;
  rejected(reason: FeedRejectReason): void;
  close?(): void;
}

function filterRegularMinuteBars(data: MinuteBars, tradingHours?: TradingHoursByDate): MinuteBars {
  const bars = data.bars.filter((bar) => {
    const t = seconds(bar.startMs);
    return isRegularHours(t, tradingHoursForTime(t, tradingHours));
  });
  return bars.length === data.bars.length ? data : { coveredFromMs: data.coveredFromMs, bars };
}

function sameMinuteKeys(a: MinuteStore, b: MinuteStore): boolean {
  if (a.coveredFromMs !== b.coveredFromMs || a.minutes.size !== b.minutes.size) return false;
  for (const key of a.minutes.keys()) {
    if (!b.minutes.has(key)) return false;
  }
  return true;
}

function buildRegularStore(fullStore: MinuteStore, tradingHours: TradingHoursByDate): MinuteStore {
  const regularStore = new MinuteStore();
  if (fullStore.coveredFromMs !== null) {
    regularStore.apply(
      "snapshot",
      filterRegularMinuteBars(
        {
          coveredFromMs: fullStore.coveredFromMs,
          bars: Array.from(fullStore.minutes.values()),
        },
        tradingHours,
      ),
    );
    regularStore.retainedFromMs = fullStore.retainedFromMs;
  }
  return regularStore;
}

interface SharedMinutes {
  readonly fullStore: MinuteStore;
  readonly fullViews: Set<BarView>;
  regularStore: MinuteStore | null;
  readonly regularViews: Set<BarView>;
  readonly gaps: LinkGaps;
  subscribed: boolean;
  stop: () => void;
}

export function hubBarRoute(
  hubFeed: Pick<HubFeed, "subscribe">,
  fetchSeed: FetchSeed = fetchCurrentBar,
  now: () => number = wallNow,
  past: PastBars = serverPastBars,
  wall: () => number = now,
): BarRoute {
  const feed = reportRelayLimits(hubFeed);
  const shared = new Map<string, SharedMinutes>();
  const seeds = sharedSeeds(fetchSeed);
  return {
    handles: (key) => key.venue !== null && (minutePeriodMinutes(key.period) !== null || isDayPeriod(key.period)),
    subscribe: (key, sub, handler) => {
      const minutes = minutePeriodMinutes(key.period);
      if ((minutes === null && !isDayPeriod(key.period)) || key.venue === null) throw new Error(`시세 허브는 ${key.venue ?? "지수"} ${key.period} 봉을 싣지 않는다`);
      const ref: StreamRef = { channel: "bars", venue: key.venue, symbol: key.symbol };
      const id = `${ref.venue}|${ref.symbol}`;
      let entry = shared.get(id);
      if (!entry) {
        const fullStore = new MinuteStore();
        const fullViews = new Set<BarView>();
        const regularViews = new Set<BarView>();
        const gaps = new LinkGaps();
        const created: SharedMinutes = { fullStore, fullViews, regularStore: null, regularViews, gaps, subscribed: false, stop: () => {} };
        shared.set(id, created);
        const stopFeed = feed.subscribe(ref, (event) => {
          if (event.type === "subscribed") {
            gaps.restored(wall());
            created.subscribed = true;
            for (const view of [...fullViews, ...regularViews]) view.subscribed();
            return;
          }
          if (event.type === "rejected") {
            gaps.lost(wall());
            created.subscribed = false;
            for (const view of [...fullViews, ...regularViews]) view.rejected(event.reason);
            return;
          }
          if (event.type === "link") {
            if (event.live) gaps.restored(wall());
            else gaps.lost(wall());
            created.subscribed = event.live;
            return;
          }
          if (event.type !== "frame" || event.frame.body.channel !== "bars") return;
          const { kind, body } = event.frame;
          const fullResult = fullStore.apply(kind, body.data);
          for (const view of [...fullViews]) view.update(fullStore, fullResult.change, body.data.bars, fullResult.evicted);
          const regularStore = created.regularStore;
          if (regularStore !== null) {
            const hadCoverage = regularStore.coveredFromMs !== null;
            const filtered = filterRegularMinuteBars(body.data, useServerCalendarStore.getState().tradingHours);
            const regularResult = regularStore.apply(kind, filtered);
            if (kind === "snapshot" || regularResult.change === "restart") {
              regularStore.retainedFromMs = fullStore.retainedFromMs;
            } else if (fullStore.retainedFromMs !== null) {
              regularStore.retainedFromMs = Math.max(
                regularStore.retainedFromMs ?? fullStore.retainedFromMs,
                fullStore.retainedFromMs,
              );
            }
            const gainedCoverage = !hadCoverage && regularStore.coveredFromMs !== null;
            if (regularResult.change === "restart" || kind !== "delta" || gainedCoverage || filtered.bars.length > 0 || regularResult.evicted.length > 0) {
              for (const view of [...regularViews]) view.update(regularStore, regularResult.change, filtered.bars, regularResult.evicted);
            }
          }
        });
        const stopCalendar = useServerCalendarStore.subscribe((state, prev) => {
          if (state.tradingHours === prev.tradingHours) return;
          if (created.regularStore === null || created.fullStore.coveredFromMs === null) return;
          const nextRegular = buildRegularStore(created.fullStore, state.tradingHours);
          if (sameMinuteKeys(created.regularStore, nextRegular)) return;
          created.regularStore = nextRegular;
          for (const view of [...regularViews]) view.update(nextRegular, "restart");
        });
        created.stop = () => {
          stopCalendar();
          stopFeed();
        };
        entry = created;
      }
      const period = key.period;
      const view: BarView = isDayPeriod(period) ? new HubPeriodEvents(sub, { ...key, period }, handler, seeds, now, past, wall) : new HubBarEvents(sub, key, minutes ?? 1, handler, past, now, wall, entry.gaps);
      const isRegular = effectiveRegularHours(key.venue, Boolean(key.regularHours));
      if (isRegular) {
        if (entry.regularStore === null) {
          entry.regularStore = buildRegularStore(entry.fullStore, useServerCalendarStore.getState().tradingHours);
        }
        entry.regularViews.add(view);
        view.update(entry.regularStore, "data");
      } else {
        entry.fullViews.add(view);
        view.update(entry.fullStore, "data");
      }
      if (entry.subscribed) view.subscribed();
      const owner = entry;
      return () => {
        view.close?.();
        const removed = isRegular ? owner.regularViews.delete(view) : owner.fullViews.delete(view);
        if (!removed) return;
        if (owner.regularViews.size === 0) owner.regularStore = null;
        if (owner.fullViews.size > 0 || owner.regularViews.size > 0) return;
        owner.stop();
        shared.delete(id);
      };
    },
  };
}
