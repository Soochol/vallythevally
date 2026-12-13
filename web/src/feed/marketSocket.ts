import type { BarRoute, FeedRoute } from "./legacy";
import { browserFeedLossDeps, createFeedLossGate, createWhaleLossGate, type FeedLossDeps, type ScreenFeedEvent, type WhaleLossGate } from "./lossGate";
import type { SeriesKey } from "../api/bars";
import type { AccountStatus } from "../api/generated/AccountStatus";
import type { ClientMessage } from "../api/generated/ClientMessage";
import type { Connection } from "../api/connection";
import type { ConnectionStatus } from "../api/generated/ConnectionStatus";
import type { DaemonJudgment } from "../api/generated/DaemonJudgment";
import type { DocumentKind } from "../api/generated/DocumentKind";
import type { FeedCloseReason } from "../api/generated/contract/FeedCloseReason";
import type { FeedKind } from "../api/generated/FeedKind";
import type { KiwoomLinkStatus } from "../api/generated/KiwoomLinkStatus";
import type { MarketSourceStatus } from "../api/generated/MarketSourceStatus";
import type { ServerMessage } from "../api/generated/ServerMessage";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";

/** 구독 하나에 오는 메시지. `resync`는 서버와 다시 연결되어 칸을 처음부터 만들어야 한다는 뜻이다(backend.md §8.3의 6). */
export type SubEvent =
  | Extract<ServerMessage, { type: "subscribed" | "bar" | "confirmed" | "reload" | "sub_error" }>
  | { type: "resync" };

/** 관심종목 현재가 쪽 메시지. `resync`는 새 연결이라 서버의 `watch_limited`가 빈 상태부터 다시 온다는 뜻이다. */
export type QuoteEvent = Extract<ServerMessage, { type: "quotes" | "watch_limited" }> | { type: "resync" };

export type FeedEvent =
  | Extract<ServerMessage, { type: "feed_subscribed" | "feed_trades" | "feed_book" | "feed_after_hours" | "feed_program" | "feed_brokers" | "feed_micro" | "feed_fresh_wall" | "feed_ofi" | "sub_error" }>
  | (Extract<ServerMessage, { type: "feed_link" }> & { readonly reason?: FeedCloseReason })
  | { type: "resync" };

export type ViEvent =
  | Extract<ServerMessage, { type: "vi_snapshot" | "vi_update" }>
  | { readonly type: "vi_reset" };

export type WhaleAvailability = "ready" | "signed_out" | "no_source" | "interrupted";

export type WhaleUnavailableReason = Exclude<WhaleAvailability, "ready">;

export type WhaleSocketEvent =
  | Extract<ServerMessage, { type: "whale_snapshot" | "whale_tick" }>
  | { readonly type: "whale_unavailable"; readonly reason: WhaleUnavailableReason; readonly quiet?: boolean }
  | { readonly type: "whale_restored" };

export type TradingAccountChange = Extract<ServerMessage, { type: "trading_account_changed" }>;

export type AccumulateSocketEvent = Extract<ServerMessage, { type: "accumulate_changed" | "accumulate_run_recorded" }>;

export interface FeedRequest {
  symbol: SymbolCode;
  kind: FeedKind;
  venue?: Venue;
}


export interface MarketSocketLike {
  subscribe(key: SeriesKey, handler: (m: SubEvent) => void): () => void;
  subscribeFeed(request: FeedRequest, handler: (m: ScreenFeedEvent) => void): () => void;
  /** 지금 연결 상태로 한 번 부르고, 바뀔 때마다 부른다. */
  watch(listener: (c: Connection) => void): () => void;
  /** 지금 보이는 관심종목 전체, 위에서부터. 마지막 것이 비어 있지 않으면 새 `hello`마다 다시 보낸다. */
  setWatch(symbols: readonly SymbolCode[], venue: Venue): void;
  onQuotes(handler: (e: QuoteEvent) => void): () => void;
}

export interface WatchRoute {
  watch(symbols: readonly SymbolCode[], venue: Venue, emit: (event: QuoteEvent) => void): void;
  stop(): void;
}

export interface ViRoute {
  subscribe(emit: (event: ViEvent) => void): () => void;
}

export interface WhaleRoute {
  subscribe(emit: (event: WhaleSocketEvent) => void): () => void;
}

export interface Transport {
  send(text: string): void;
  close(): void;
}

export interface TransportEvents {
  message(text: string): void;
  close(): void;
}

export type Connect = (url: string, on: TransportEvents) => Transport;

export const browserConnect: Connect = (url, on) => {
  const ws = new WebSocket(url);
  ws.onmessage = (e) => {
    if (typeof e.data === "string") on.message(e.data);
  };
  ws.onclose = () => on.close();
  return { send: (text) => ws.send(text), close: () => ws.close() };
};

export const RECONNECT_DELAYS_S = [1, 2, 5, 10] as const;

export function sameOriginWsUrl(loc: Pick<Location, "protocol" | "host">): string {
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/api/ws`;
}

function parseServerMessage(text: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("type" in value) || typeof value.type !== "string") return null;
  return value as ServerMessage;
}

interface FeedSubscription {
  request: FeedRequest;
  receive: (m: FeedEvent) => void;
  emit: (m: FeedEvent) => void;
}

interface Subscription {
  key: SeriesKey;
  handler: (m: SubEvent) => void;
}

/** 탭 하나에 WebSocket 하나(`/api/ws`). 끊기면 다시 붙고, 새 `hello`마다 모든 구독을 다시 보낸다. */
export class MarketSocket implements MarketSocketLike {
  private transport: Transport | null = null;
  private running = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextSub = 1;
  private connection: Connection = { socket: "connecting" };
  private readonly subs = new Map<string, Subscription>();
  private readonly feeds = new Map<string, FeedSubscription>();
  private readonly watchers = new Set<(c: Connection) => void>();
  private watchSymbols: SymbolCode[] = [];
  private watchVenue: Venue = "combined";
  private readonly quoteHandlers = new Set<(e: QuoteEvent) => void>();
  private readonly viHandlers = new Set<(e: ViEvent) => void>();
  private readonly whaleHandlers = new Set<(e: WhaleSocketEvent) => void>();
  private readonly accumulateHandlers = new Set<(event: AccumulateSocketEvent) => void>();
  private readonly feedTaps = new Set<(request: FeedRequest, event: FeedEvent, sub: string) => void>();
  private readonly tradingAccountHandlers = new Set<(change: TradingAccountChange) => void>();
  private feedRoute: FeedRoute | null = null;
  private watchRoute: WatchRoute | null = null;
  private barRoute: BarRoute | null = null;
  private viRoute: ViRoute | null = null;
  private stopViRoute: (() => void) | null = null;
  private whaleRoute: WhaleRoute | null = null;
  private stopWhaleRoute: (() => void) | null = null;
  private whaleUnavailableReason: WhaleUnavailableReason = "no_source";
  private socketless = false;
  private readonly routedBars = new Map<string, () => void>();
  private readonly routedFeeds = new Map<string, () => void>();
  private readonly whaleLoss: WhaleLossGate;

  constructor(private readonly opts: { url: () => string; connect?: Connect; onKiwoomLink?: (status: KiwoomLinkStatus) => void; onMarketSource?: (status: MarketSourceStatus) => void; onAccount?: (status: AccountStatus) => void; onSetupChanged?: (kinds: readonly DocumentKind[]) => void; onCollectorDaemon?: (judgment: DaemonJudgment, at: UnixSeconds) => void; feedLoss?: FeedLossDeps }) {
    this.whaleLoss = createWhaleLossGate((event) => {
      for (const handler of this.whaleHandlers) handler(event);
    }, opts.feedLoss ?? browserFeedLossDeps);
  }

  start(): void {
    if (this.running) return;
    this.socketless = false;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const t = this.transport;
    this.transport = null;
    t?.close();
    this.setConnection({ socket: "closed" });
  }

  serveWithoutSocket(since: UnixSeconds): void {
    this.stop();
    this.socketless = true;
    this.setConnection({ socket: "open", status: { realtime: "live", since, backfilling: false } });
    if (this.whaleHandlers.size > 0 && this.whaleRoute === null) {
      this.emitWhale({ type: "whale_unavailable", reason: this.whaleUnavailableReason });
    }
  }

  subscribe(key: SeriesKey, handler: (m: SubEvent) => void): () => void {
    const sub = `s${this.nextSub++}`;
    this.subs.set(sub, { key, handler });
    if (this.barRoute?.handles(key)) {
      this.routedBars.set(sub, this.barRoute.subscribe(key, sub, handler));
    } else if (this.connection.socket === "open" && !this.socketless) {
      this.sendSubscribe(sub, key);
    }
    return () => {
      if (!this.subs.delete(sub)) return;
      const stop = this.routedBars.get(sub);
      if (stop) {
        this.routedBars.delete(sub);
        stop();
      } else if (this.connection.socket === "open" && !this.socketless) {
        this.send({ type: "unsubscribe", sub });
      }
    };
  }

  routeFeeds(route: FeedRoute | null): void {
    if (this.feedRoute === route) return;
    this.feedRoute = route;
    const socketOpen = this.connection.socket === "open" && !this.socketless;
    for (const [sub, entry] of this.feeds) {
      const prevStop = this.routedFeeds.get(sub);
      if (prevStop) {
        this.routedFeeds.delete(sub);
        prevStop();
      }
      if (route?.handles(entry.request)) {
        if (!prevStop && socketOpen) this.send({ type: "unsubscribe", sub });
        this.routedFeeds.set(sub, route.subscribe(entry.request, sub, entry.emit));
      } else if (prevStop && socketOpen) {
        this.sendSubscribeFeed(sub, entry.request);
      }
    }
  }

  routeBars(route: BarRoute | null): void {
    if (this.barRoute === route) return;
    this.barRoute = route;
    const socketOpen = this.connection.socket === "open" && !this.socketless;
    for (const [sub, { key, handler }] of this.subs) {
      const prevStop = this.routedBars.get(sub);
      if (prevStop) {
        this.routedBars.delete(sub);
        prevStop();
      }
      if (route?.handles(key)) {
        if (!prevStop && socketOpen) this.send({ type: "unsubscribe", sub });
        this.routedBars.set(sub, route.subscribe(key, sub, handler));
      } else if (prevStop && socketOpen) {
        this.sendSubscribe(sub, key);
      }
    }
  }

  routeWatch(route: WatchRoute | null): void {
    if (this.watchRoute !== route) this.watchRoute?.stop();
    this.watchRoute = route;
    route?.watch(this.watchSymbols, this.watchVenue, (event) => this.emitQuotes(event));
  }

  routeVi(route: ViRoute | null): void {
    const hadRoute = this.stopViRoute !== null;
    this.stopViRoute?.();
    this.stopViRoute = null;
    this.viRoute = route;
    if (route === null) {
      if (hadRoute) this.emitVi({ type: "vi_reset" });
      return;
    }
    if (this.viHandlers.size > 0) {
      this.stopViRoute = route.subscribe((event) => this.emitVi(event));
    }
  }

  routeWhales(route: WhaleRoute | null, unavailableReason: WhaleUnavailableReason = "no_source"): void {
    const prevRoute = this.whaleRoute;
    this.stopWhaleRoute?.();
    this.stopWhaleRoute = null;
    this.whaleLoss.dispose();
    this.whaleRoute = route;
    this.whaleUnavailableReason = unavailableReason;
    if (route === null) {
      if (this.socketless && this.whaleHandlers.size > 0) {
        this.emitWhale({ type: "whale_unavailable", reason: unavailableReason });
      } else if (!this.socketless && prevRoute !== null && this.whaleHandlers.size > 0 && this.connection.socket === "open") {
        this.send({ type: "subscribe_whales" });
      }
      return;
    }
    if (!this.socketless && prevRoute === null && this.whaleHandlers.size > 0 && this.connection.socket === "open") {
      this.send({ type: "unsubscribe_whales" });
    }
    if (this.whaleHandlers.size > 0) {
      this.stopWhaleRoute = route.subscribe((event) => this.emitWhale(event));
    }
  }

  subscribeFeed(request: FeedRequest, handler: (m: ScreenFeedEvent) => void): () => void {
    const sub = `s${this.nextSub++}`;
    const loss = createFeedLossGate(sub, handler, this.opts.feedLoss ?? browserFeedLossDeps);
    const emit = (m: FeedEvent) => {
      loss.receive(m);
      if (m.type !== "resync") for (const tap of this.feedTaps) tap(request, m, sub);
    };
    this.feeds.set(sub, { request, receive: loss.receive, emit });
    if (this.feedRoute?.handles(request)) {
      this.routedFeeds.set(sub, this.feedRoute.subscribe(request, sub, emit));
    } else if (this.connection.socket === "open" && !this.socketless) {
      this.sendSubscribeFeed(sub, request);
    }
    return () => {
      if (!this.feeds.delete(sub)) return;
      loss.dispose();
      const stop = this.routedFeeds.get(sub);
      if (stop) {
        this.routedFeeds.delete(sub);
        stop();
      } else if (this.connection.socket === "open" && !this.socketless) {
        this.send({ type: "unsubscribe", sub });
      }
    };
  }

  watch(listener: (c: Connection) => void): () => void {
    this.watchers.add(listener);
    listener(this.connection);
    return () => this.watchers.delete(listener);
  }

  setWatch(symbols: readonly SymbolCode[], venue: Venue): void {
    this.watchSymbols = [...symbols];
    this.watchVenue = venue;
    if (this.watchRoute) return this.watchRoute.watch(this.watchSymbols, venue, (event) => this.emitQuotes(event));
    if (this.connection.socket === "open") this.sendWatch();
  }

  onQuotes(handler: (e: QuoteEvent) => void): () => void {
    this.quoteHandlers.add(handler);
    return () => this.quoteHandlers.delete(handler);
  }

  onVi(handler: (e: ViEvent) => void): () => void {
    const wasEmpty = this.viHandlers.size === 0;
    this.viHandlers.add(handler);
    if (wasEmpty && this.viRoute !== null && this.stopViRoute === null) {
      this.stopViRoute = this.viRoute.subscribe((event) => this.emitVi(event));
    }
    return () => {
      this.viHandlers.delete(handler);
      if (this.viHandlers.size === 0 && this.stopViRoute !== null) {
        this.stopViRoute();
        this.stopViRoute = null;
      }
    };
  }

  subscribeWhales(handler: (e: WhaleSocketEvent) => void): () => void {
    const wasEmpty = this.whaleHandlers.size === 0;
    this.whaleHandlers.add(handler);
    if (this.whaleRoute !== null) {
      if (wasEmpty && this.stopWhaleRoute === null) {
        this.stopWhaleRoute = this.whaleRoute.subscribe((event) => this.emitWhale(event));
      }
    } else if (this.socketless) {
      handler({ type: "whale_unavailable", reason: this.whaleUnavailableReason });
    } else if (wasEmpty && this.connection.socket === "open") {
      this.send({ type: "subscribe_whales" });
    }
    return () => {
      if (!this.whaleHandlers.delete(handler)) return;
      if (this.whaleHandlers.size === 0) {
        this.whaleLoss.dispose();
        if (this.stopWhaleRoute !== null) {
          this.stopWhaleRoute();
          this.stopWhaleRoute = null;
        } else if (!this.socketless && this.whaleRoute === null && this.connection.socket === "open") {
          this.send({ type: "unsubscribe_whales" });
        }
      }
    };
  }

  onFeedTap(handler: (request: FeedRequest, event: FeedEvent, sub: string) => void): () => void {
    this.feedTaps.add(handler);
    return () => this.feedTaps.delete(handler);
  }

  hasFeedSub(sub: string): boolean {
    return this.feeds.has(sub);
  }

  watchTradingAccount(handler: (change: TradingAccountChange) => void): () => void {
    this.tradingAccountHandlers.add(handler);
    return () => this.tradingAccountHandlers.delete(handler);
  }

  watchAccumulate(handler: (event: AccumulateSocketEvent) => void): () => void {
    this.accumulateHandlers.add(handler);
    return () => this.accumulateHandlers.delete(handler);
  }

  private connect(): void {
    this.timer = null;
    const transport = (this.opts.connect ?? browserConnect)(this.opts.url(), {
      message: (text) => {
        if (this.transport === transport) this.onMessage(text);
      },
      close: () => {
        if (this.transport === transport) this.onClose();
      },
    });
    this.transport = transport;
  }

  private onClose(): void {
    this.transport = null;
    this.setConnection({ socket: "closed" });
    if (!this.running) return;
    const delay = RECONNECT_DELAYS_S[Math.min(this.attempt, RECONNECT_DELAYS_S.length - 1)]!;
    this.attempt++;
    this.timer = setTimeout(() => this.connect(), delay * 1000);
  }

  private onMessage(text: string): void {
    const m = parseServerMessage(text);
    if (!m) return;
    switch (m.type) {
      case "hello":
        return this.onHello(m.status);
      case "status":
        if (this.connection.socket === "open") this.setConnection({ socket: "open", status: m.status });
        return;
      case "sub_error": {
        const feed = !this.routedFeeds.has(m.sub) ? this.feeds.get(m.sub) : undefined;
        if (feed) feed.receive(m);
        else if (!this.routedBars.has(m.sub)) this.subs.get(m.sub)?.handler(m);
        return;
      }
      case "feed_subscribed":
      case "feed_trades":
      case "feed_book":
      case "feed_after_hours":
      case "feed_program":
      case "feed_brokers":
      case "feed_micro":
      case "feed_fresh_wall":
      case "feed_ofi":
      case "feed_link": {
        const feed = !this.routedFeeds.has(m.sub) ? this.feeds.get(m.sub) : undefined;
        if (feed) {
          feed.receive(m);
          for (const tap of this.feedTaps) tap(feed.request, m, m.sub);
        }
        return;
      }
      case "subscribed":
      case "bar":
      case "confirmed":
      case "reload":
        if (!this.routedBars.has(m.sub)) this.subs.get(m.sub)?.handler(m);
        return;
      case "quotes":
      case "watch_limited":
        return this.emitQuotes(m);
      case "vi_snapshot":
      case "vi_update":
        if (this.viRoute !== null) return;
        return this.emitVi(m);
      case "whale_snapshot":
      case "whale_tick":
        if (this.whaleRoute !== null) return;
        return this.emitWhale(m);
      case "kiwoom_link":
        return this.opts.onKiwoomLink?.(m.status);
      case "market_source":
        return this.opts.onMarketSource?.(m.status);
      case "account":
        return this.opts.onAccount?.(m.status);
      case "setup_changed":
        return this.opts.onSetupChanged?.(m.kinds);
      case "collector_daemon":
        return this.opts.onCollectorDaemon?.(m.judgment, m.at);
      case "trading_account_changed":
        for (const handler of this.tradingAccountHandlers) handler(m);
        return;
      case "accumulate_changed":
      case "accumulate_run_recorded":
        for (const handler of this.accumulateHandlers) handler(m);
        return;
      default:
        return;
    }
  }

  private onHello(status: ConnectionStatus): void {
    this.attempt = 0;
    this.setConnection({ socket: "open", status });
    const subs = [...this.subs].filter(([sub]) => !this.routedBars.has(sub));
    for (const [sub, { key }] of subs) this.sendSubscribe(sub, key);
    for (const [sub, { handler }] of subs) if (this.subs.has(sub) && !this.routedBars.has(sub)) handler({ type: "resync" });
    const feeds = [...this.feeds].filter(([sub]) => !this.routedFeeds.has(sub));
    for (const [sub, { request }] of feeds) this.sendSubscribeFeed(sub, request);
    for (const [sub, { receive }] of feeds) if (this.feeds.has(sub) && !this.routedFeeds.has(sub)) receive({ type: "resync" });
    if (this.watchSymbols.length > 0) this.sendWatch();
    if (this.whaleHandlers.size > 0 && this.whaleRoute === null) this.send({ type: "subscribe_whales" });
    this.emitQuotes({ type: "resync" });
  }

  private sendWatch(): void {
    this.send({ type: "watch", symbols: this.watchSymbols, venue: this.watchVenue });
  }

  private emitQuotes(e: QuoteEvent): void {
    for (const h of this.quoteHandlers) h(e);
  }

  private emitVi(e: ViEvent): void {
    for (const h of this.viHandlers) h(e);
  }

  private emitWhale(e: WhaleSocketEvent): void {
    this.whaleLoss.receive(e);
  }

  private sendSubscribe(sub: string, key: SeriesKey): void {
    this.send({ type: "subscribe", sub, symbol: key.symbol, venue: key.venue, period: key.period });
  }

  private sendSubscribeFeed(sub: string, request: FeedRequest): void {
    this.send({ type: "subscribe_feed", sub, symbol: request.symbol, kind: request.kind, venue: request.venue ?? null });
  }

  private send(m: ClientMessage): void {
    this.transport?.send(JSON.stringify(m));
  }

  private setConnection(c: Connection): void {
    this.connection = c;
    for (const w of this.watchers) w(c);
  }
}
