import type { Bar } from "../api/generated/Bar";
import type { FeedBook } from "../api/generated/FeedBook";
import type { Period } from "../api/generated/Period";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { MinuteBars } from "../api/generated/contract/MinuteBars";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { BookState } from "../api/generated/contract/BookState";
import type { FeedRejectReason } from "../api/generated/contract/FeedRejectReason";
import type { TradePrint } from "../api/generated/contract/TradePrint";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { SeriesKey } from "../api/bars";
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

const rejectCode = (reason: FeedRejectReason): SubErrorCode => (reason === "unknown_symbol" ? "unknown_symbol" : "realtime_limit");

export class LegacyFeedEvents {
  private seen = false;
  private down = false;
  private resynced = false;

  constructor(
    private readonly sub: string,
    private readonly request: FeedRequest & { kind: "trades" | "book" },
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
        return this.deliver({ type: "feed_link", sub: this.sub, live: event.live, at: seconds(event.atMs) });
      case "frame": {
        const { frame } = event;
        const body = frame.body;
        if (body.channel === "book") return this.deliver({ type: "feed_book", sub: this.sub, book: legacyBook(body.data) });
        if (body.channel !== "trades") return;
        if (frame.kind === "snapshot") {
          if (this.seen && !this.resynced) this.deliver({ type: "resync" });
          this.resynced = false;
          this.seen = true;
          return;
        }
        this.seen = true;
        this.resynced = false;
        if (body.data.length > 0) this.deliver({ type: "feed_trades", sub: this.sub, seq: frame.sequence, trades: body.data.map((print) => legacyTrade(print, event.stream.venue)) });
        return;
      }
    }
  }
}

const isHubKind = (request: FeedRequest): request is FeedRequest & { kind: "trades" | "book" } => request.kind === "trades" || request.kind === "book";

export function hubFeedRoute(feed: HubFeed): FeedRoute {
  return {
    handles: isHubKind,
    subscribe: (request, sub, handler) => {
      if (!isHubKind(request)) throw new Error(`시세 허브는 ${request.kind}을 싣지 않는다`);
      const events = new LegacyFeedEvents(sub, request, handler);
      return feed.subscribe({ channel: request.kind, venue: request.venue ?? "combined", symbol: request.symbol }, (event) => events.receive(event));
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

  apply(kind: "snapshot" | "delta", data: MinuteBars): MinuteChange {
    const known = this.coveredFromMs !== null;
    const restart = known && (kind === "snapshot" || this.coveredFromMs !== data.coveredFromMs);
    if (kind === "snapshot" || this.coveredFromMs !== data.coveredFromMs) this.minutes.clear();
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

interface SharedMinutes {
  readonly store: MinuteStore;
  readonly views: Set<HubBarEvents>;
  readonly stop: () => void;
}

export function hubBarRoute(feed: HubFeed): BarRoute {
  const shared = new Map<string, SharedMinutes>();
  return {
    handles: (key) => key.venue === "combined" && periodMinutes(key.period) !== null,
    subscribe: (key, sub, handler) => {
      const minutes = periodMinutes(key.period);
      if (minutes === null || key.venue !== "combined") throw new Error(`시세 허브는 ${key.venue ?? "지수"} ${key.period} 봉을 싣지 않는다`);
      const ref: StreamRef = { channel: "bars", venue: key.venue, symbol: key.symbol };
      const id = `${ref.venue}|${ref.symbol}`;
      let entry = shared.get(id);
      if (!entry) {
        const store = new MinuteStore();
        const views = new Set<HubBarEvents>();
        const stop = feed.subscribe(ref, (event) => {
          if (event.type === "rejected") for (const view of [...views]) view.rejected(event.reason);
          if (event.type !== "frame" || event.frame.body.channel !== "bars") return;
          const change = store.apply(event.frame.kind, event.frame.body.data);
          for (const view of [...views]) view.update(store, change);
        });
        entry = { store, views, stop };
        shared.set(id, entry);
      }
      const view = new HubBarEvents(sub, minutes, handler);
      entry.views.add(view);
      view.update(entry.store, "data");
      const owner = entry;
      return () => {
        if (!owner.views.delete(view) || owner.views.size > 0) return;
        owner.stop();
        shared.delete(id);
      };
    },
  };
}
