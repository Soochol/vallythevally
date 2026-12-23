import type { FeedBody } from "../../api/generated/contract/FeedBody";
import type { FeedVenue } from "../../api/generated/contract/FeedVenue";
import type { FrameKind } from "../../api/generated/contract/FrameKind";
import type { EngineMarketData } from "../../vault/engine/types";
import type { HubFeed } from "../client";
import { StreamCache } from "../hub";
import { type HubEvent, type HubFrame, type StreamId, type StreamRef, streamId } from "../protocol";
import { TradeMinutes } from "./tradeMinutes";

export type EngineFeedChannel = "trades" | "book" | "quote" | "index" | "program" | "brokers" | "after_hours" | "bars" | "expected";

const COMBINED_CHANNELS: ReadonlySet<string> = new Set<EngineFeedChannel>(["trades", "index", "program", "brokers", "after_hours", "expected"]);

const VENUE_CHANNELS: ReadonlySet<string> = new Set<EngineFeedChannel>(["quote", "book", "bars"]);

const BAR_VENUES: readonly FeedVenue[] = ["combined", "krx", "nxt"];

export const engineCarries = (ref: Pick<StreamRef, "channel" | "venue">): boolean =>
  VENUE_CHANNELS.has(ref.channel) || (ref.venue === "combined" && COMBINED_CHANNELS.has(ref.channel));

export interface EngineFeedDeps {
  readonly now: () => number;
}

interface Stream {
  readonly ref: StreamRef;
  readonly handlers: Set<(event: HubEvent) => void>;
  up: boolean;
  fresh: boolean;
  sequence: number;
  cache: StreamCache | null;
  producer: TradeMinutes | null;
}

export class EngineFeed implements Pick<HubFeed, "subscribe"> {
  private readonly streams = new Map<StreamId, Stream>();
  private seated: ReadonlySet<string> = new Set();
  private live = false;

  constructor(private readonly deps: EngineFeedDeps) {}

  subscribe(ref: StreamRef, handler: (event: HubEvent) => void): () => void {
    if (!engineCarries(ref)) {
      let active = true;
      queueMicrotask(() => {
        if (active) handler({ type: "rejected", stream: ref, reason: "unsupported_stream" });
      });
      return () => {
        active = false;
      };
    }
    const id = streamId(ref);
    const stream = this.streams.get(id) ?? this.open(id, ref);
    stream.handlers.add(handler);
    queueMicrotask(() => {
      if (!stream.handlers.has(handler)) return;
      if (stream.up) this.catchUp(stream, handler);
      else this.refresh(stream);
    });
    return () => {
      if (stream.handlers.delete(handler)) this.forgetUnseated(id, stream);
    };
  }

  setSeats(seated: ReadonlySet<string>, live: boolean): void {
    this.seated = seated;
    this.live = live;
    for (const [id, stream] of [...this.streams]) {
      this.refresh(stream);
      this.forgetUnseated(id, stream);
    }
  }

  receiveMarket(data: readonly EngineMarketData[]): void {
    for (const item of data) {
      switch (item.type) {
        case "trades": {
          if (item.prints.length === 0) break;
          for (const venue of BAR_VENUES) {
            const producer = this.streams.get(streamId({ channel: "bars", venue, symbol: item.symbol }))?.producer;
            producer?.push(venue === "combined" ? item.prints : item.prints.filter((print) => print.venue === venue));
          }
          this.deliver(item.symbol, "trades", "combined", { channel: "trades", data: [...item.prints] });
          break;
        }
        case "book": {
          this.deliver(item.symbol, "book", item.venue, { channel: "book", data: item.state });
          const { atMs, expected } = item.state;
          if (item.venue === "combined" && expected !== null && expected.price > 0) this.deliver(item.symbol, "expected", "combined", { channel: "expected", data: { atMs, price: expected.price, previousClose: 0 } });
          break;
        }
        case "quote":
          this.deliver(item.symbol, "quote", item.venue, { channel: "quote", data: item.state });
          break;
        case "index":
          this.deliver(item.symbol, "index", "combined", { channel: "index", data: item.state });
          break;
        case "program":
          this.deliver(item.symbol, "program", "combined", { channel: "program", data: [...item.rows] });
          break;
        case "brokers":
          this.deliver(item.symbol, "brokers", "combined", { channel: "brokers", data: item.state });
          break;
        case "after_hours":
          this.deliver(item.symbol, "after_hours", "combined", { channel: "after_hours", data: item.state });
          break;
      }
    }
  }

  private open(id: StreamId, ref: StreamRef): Stream {
    const stream: Stream = { ref, handlers: new Set(), up: false, fresh: true, sequence: 0, cache: null, producer: null };
    this.streams.set(id, stream);
    return stream;
  }

  private forgetUnseated(id: StreamId, stream: Stream): void {
    if (!stream.up && stream.handlers.size === 0 && this.streams.get(id) === stream) this.streams.delete(id);
  }

  private refresh(stream: Stream): void {
    const should = this.live && this.seated.has(stream.ref.symbol);
    if (should && !stream.up) this.bringUp(stream);
    else if (!should && stream.up) this.bringDown(stream);
  }

  private bringUp(stream: Stream): void {
    stream.up = true;
    stream.fresh = true;
    stream.cache = null;
    this.broadcast(stream, { type: "subscribed", stream: stream.ref });
    const { channel } = stream.ref;
    if (channel === "trades") this.frame(stream, "snapshot", { channel: "trades", data: [] });
    else if (channel === "program") this.frame(stream, "snapshot", { channel: "program", data: [] });
    else if (channel === "bars") stream.producer = new TradeMinutes((kind, data) => this.frame(stream, kind, { channel: "bars", data }));
  }

  private bringDown(stream: Stream): void {
    stream.up = false;
    stream.cache = null;
    stream.producer?.close();
    stream.producer = null;
    this.broadcast(stream, { type: "link", stream: stream.ref, live: false, atMs: this.deps.now(), cause: "source_interrupted" });
  }

  private catchUp(stream: Stream, handler: (event: HubEvent) => void): void {
    handler({ type: "subscribed", stream: stream.ref });
    const body = stream.cache?.materialize() ?? null;
    if (body !== null) handler({ type: "frame", stream: stream.ref, frame: { kind: "cache", venue: stream.ref.venue, symbol: 0, sequence: stream.sequence, body } });
  }

  private deliver(symbol: string, channel: EngineFeedChannel, venue: FeedVenue, body: FeedBody): void {
    const stream = this.streams.get(streamId({ channel, venue, symbol }));
    if (!stream?.up) return;
    this.frame(stream, stream.fresh ? "snapshot" : "delta", body);
  }

  private frame(stream: Stream, kind: FrameKind, body: FeedBody): void {
    stream.fresh = false;
    stream.sequence += 1;
    const frame: HubFrame = { kind, venue: stream.ref.venue, symbol: 0, sequence: stream.sequence, body };
    (stream.cache ??= new StreamCache()).apply(frame);
    this.broadcast(stream, { type: "frame", stream: stream.ref, frame });
  }

  private broadcast(stream: Stream, event: HubEvent): void {
    for (const handler of [...stream.handlers]) handler(event);
  }
}
