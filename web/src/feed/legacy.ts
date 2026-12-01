import type { FeedBook } from "../api/generated/FeedBook";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { BookState } from "../api/generated/contract/BookState";
import type { FeedRejectReason } from "../api/generated/contract/FeedRejectReason";
import type { TradePrint } from "../api/generated/contract/TradePrint";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { FeedEvent, FeedRequest } from "../api/socket";
import type { HubFeed } from "./client";
import type { HubEvent, StreamRef } from "./protocol";

export interface FeedRoute {
  handles(request: FeedRequest): boolean;
  subscribe(request: FeedRequest, sub: string, handler: (event: FeedEvent) => void): () => void;
}

const seconds = (atMs: number) => Math.floor(atMs / 1000);

export function legacyTrade(print: TradePrint, venue: StreamRef["venue"]): FeedTrade {
  return { t: seconds(print.atMs), price: print.price, qty: print.side === "sell" ? -print.quantity : print.quantity, venue: venue === "combined" ? null : venue, strength: null };
}

const levels = (side: BookState["asks"]) => side.map((level) => ({ price: level.price, qty: level.quantity }));

export function legacyBook(book: BookState): FeedBook {
  return { t: seconds(book.atMs), asks: levels(book.asks), bids: levels(book.bids), totalAskQty: book.totalAskQuantity, totalBidQty: book.totalBidQuantity, expected: null };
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
