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

export class HubBarEvents {
  private readonly minutes = new Map<number, MinuteBar>();
  private coveredFromMs: number | null = null;
  private bucketMs: number | null = null;
  private subscribed = false;

  constructor(
    private readonly sub: string,
    private readonly periodMinutes: number,
    private readonly deliver: (event: SubEvent) => void,
  ) {}

  receive(event: HubEvent): void {
    switch (event.type) {
      case "rejected":
        return this.deliver({ type: "sub_error", sub: this.sub, code: rejectCode(event.reason) });
      case "subscribed":
      case "link":
        return;
      case "frame": {
        const body = event.frame.body;
        if (body.channel !== "bars") return;
        if (event.frame.kind === "snapshot" && this.subscribed) {
          this.minutes.clear();
          this.bucketMs = null;
          this.subscribed = false;
          this.deliver({ type: "resync" });
        }
        return this.absorb(body.data);
      }
    }
  }

  private complete(bucketMs: number): boolean {
    return this.coveredFromMs !== null && this.coveredFromMs <= bucketMs;
  }

  private bucketBar(bucketMs: number): Bar | null {
    const span = this.periodMinutes * 60_000;
    return merged([...this.minutes.values()].filter((bar) => bar.startMs < bucketMs + span), bucketMs);
  }

  private absorb(data: MinuteBars): void {
    if (this.coveredFromMs !== data.coveredFromMs) {
      this.coveredFromMs = data.coveredFromMs;
      const firstMinute = bucketOf(data.coveredFromMs, 1);
      for (const start of [...this.minutes.keys()]) if (start < firstMinute) this.minutes.delete(start);
    }
    for (const bar of data.bars) this.minutes.set(bar.startMs, bar);
    const latest = Math.max(...this.minutes.keys());
    if (!Number.isFinite(latest)) return;
    const bucketMs = bucketOf(latest, this.periodMinutes);
    for (const start of [...this.minutes.keys()]) if (start < bucketMs - this.periodMinutes * 60_000) this.minutes.delete(start);
    const previous = this.bucketMs;
    this.bucketMs = bucketMs;
    if (!this.subscribed) {
      this.subscribed = true;
      const current = this.complete(bucketMs) ? this.bucketBar(bucketMs) : null;
      this.deliver({ type: "subscribed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, current });
      return;
    }
    if (previous !== null && previous < bucketMs && this.complete(previous)) {
      const closed = this.bucketBar(previous);
      if (closed) this.deliver({ type: "confirmed", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar: closed });
    }
    if (!this.complete(bucketMs)) return;
    const bar = this.bucketBar(bucketMs);
    if (bar) this.deliver({ type: "bar", sub: this.sub, seq: UNSEQUENCED_HUB_BAR, bar });
  }
}

export function hubBarRoute(feed: HubFeed): BarRoute {
  return {
    handles: (key) => key.venue !== null && periodMinutes(key.period) !== null,
    subscribe: (key, sub, handler) => {
      const minutes = periodMinutes(key.period);
      if (minutes === null || key.venue === null) throw new Error(`시세 허브는 ${key.period} 봉을 싣지 않는다`);
      const events = new HubBarEvents(sub, minutes, handler);
      return feed.subscribe({ channel: "bars", venue: key.venue, symbol: key.symbol }, (event) => events.receive(event));
    },
  };
}
