import { create } from "zustand";
import type { Connection } from "../api/connection";
import { MarketSocket, sameOriginWsUrl, type SubEvent } from "../feed/marketSocket";
import { fetchQuotePages } from "../api/userData";
import { receiveCollectorDaemon } from "../features/collector-board/alerts";
import { serverMarketClosedNow } from "./marketClosed";
import { readFeedHubUrl } from "../feed/config";
import { browserFeedLossDeps, type FeedLossDeps, type ScreenFeedEvent } from "../feed/lossGate";
import { readDirectEnabled } from "../feed/direct/config";
import { serverPastBars, shareMainLoadsWithSeeds } from "../feed/direct/pastBars";
import { directBarRoute, directFeedRoute, directQuoteSource, hubBarsOrPolling } from "../feed/router";
import { NO_WORKSPACE_SEATS, WANT_PRIORITY, type WorkspaceSeats } from "../feed/seats";
import { type BarRoute, combinedBarsOnly, type FeedRoute, hubBarRoute, hubFeedRoute } from "../feed/hubRoutes";
import { publicWatchRoute } from "../feed/quotes";
import { startEnginePort, startHubFeed, type DirectRuntime } from "../feed/start";
import { hubViRoute } from "../feed/vi";
import { hubWhaleRoute } from "../feed/whale";
import type { AccountStatus } from "../api/accountTypes";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { HubEvent, HubLinkState, StreamRef } from "../feed/protocol";
import type { HubFeed, SubscribableHub } from "../feed/client";
import type { DirectEngine } from "../feed/router";
import { readVaultLocation } from "../vault-client/config";
import { indexBarRoute } from "../session/indexBars";
import { barRouteWithFallback, feedRouteWithFallback, restBarRoute, restFeedRoute } from "../session/restFeeds";
import { useServerModeStore } from "../api/serverMode";
import { serverNow, useServerClock } from "../api/serverClock";
import { useAccountStore } from "./account";
import { liveDays, type QuoteSource } from "./daySummary";
import { directFeedLive, useKeyPresenceStore } from "./keyPresence";
import { receiveKiwoomLinkPush, receiveMarketSourcePush } from "./kiwoomLink";
import { OpeningExpectedBook } from "./openingExpected";
import { QuoteBook } from "./quoteBook";
import { stopCauseAfter, useRealtimeStopsStore } from "./realtimeStops";
import { useUiStore } from "./ui";
import { ExpectedHistoryStore } from "./expectedHistory";
import { ViBook } from "./viBook";
import { WhaleBook } from "./whaleBook";

const feedLossDeps: FeedLossDeps = {
  ...browserFeedLossDeps,
  closedToday: () => serverMarketClosedNow(),
  watch: (changed) => {
    const stops = [browserFeedLossDeps.watch(changed), useRealtimeStore.subscribe(changed), useServerModeStore.subscribe(changed)];
    return () => {
      for (const stop of stops) stop();
    };
  },
};

function reportStreamEvent(sub: string, symbol: SymbolCode, event: ScreenFeedEvent | SubEvent | null): void {
  const { streams, reportStream } = useRealtimeStopsStore.getState();
  reportStream(sub, symbol, event === null ? null : stopCauseAfter(event, streams.get(sub)?.cause ?? null));
}

export const marketSocket = new MarketSocket({ feedLoss: feedLossDeps, onStreamEvent: reportStreamEvent, url: () => sameOriginWsUrl(location), onKiwoomLink: receiveKiwoomLinkPush, onMarketSource: receiveMarketSourcePush, onCollectorDaemon: receiveCollectorDaemon });

const feedHubUrl = readFeedHubUrl();
const hubFeed = feedHubUrl ? startHubFeed(feedHubUrl) : null;
const hubFeeds = hubFeed ? hubFeedRoute(hubFeed) : null;
const hubVenueBars = hubFeed ? hubBarRoute(hubFeed) : null;
const hubBars = hubVenueBars && combinedBarsOnly(hubVenueBars);
if (hubBars) shareMainLoadsWithSeeds();
marketSocket.routeFeeds(hubFeeds);
marketSocket.routeBars(hubBars);

export interface AccountStatusSource {
  getState(): { readonly status: AccountStatus | null };
  subscribe(listener: (state: { readonly status: AccountStatus | null }) => void): () => void;
}

export function bindPublicViRoute(
  socket: Pick<MarketSocket, "routeVi">,
  feed: Pick<HubFeed, "subscribe"> | null,
  account: AccountStatusSource,
): () => void {
  if (feed === null) {
    socket.routeVi(null);
    return () => {};
  }
  let active = account.getState().status?.state === "signed_in";
  socket.routeVi(active ? hubViRoute(feed) : null);
  return account.subscribe((state) => {
    const next = state.status?.state === "signed_in";
    if (next === active) return;
    active = next;
    socket.routeVi(active ? hubViRoute(feed) : null);
  });
}

export function bindPublicWhaleRoute(
  socket: Pick<MarketSocket, "routeWhales">,
  feed: Pick<HubFeed, "subscribe"> | null,
  account: AccountStatusSource,
): () => void {
  const apply = (status: AccountStatus | null) => {
    if (status?.state === "signed_in") {
      socket.routeWhales(feed ? hubWhaleRoute(feed) : null, "no_source");
      return;
    }
    socket.routeWhales(null, "signed_out");
  };
  let lastState = account.getState().status?.state ?? null;
  apply(account.getState().status);
  return account.subscribe((state) => {
    const nextState = state.status?.state ?? null;
    if (nextState === lastState) return;
    lastState = nextState;
    apply(state.status);
  });
}

type DirectFeedPresence = Parameters<typeof directFeedLive>[0];

export interface DirectFeedPresenceSource {
  getState(): DirectFeedPresence;
  subscribe(listener: (state: DirectFeedPresence) => void): () => void;
}

export function bindPublicRealtime(
  socket: Pick<MarketSocket, "reportRealtime">,
  hub: Pick<HubFeed, "watchLink"> | null,
  presence: DirectFeedPresenceSource,
  now: () => UnixSeconds,
): () => void {
  if (hub === null) return () => {};
  let hubLink: HubLinkState = "pending";
  const report = () => socket.reportRealtime(hubLink !== "lost" || directFeedLive(presence.getState()) ? "live" : "reconnecting", now());
  const stopPresence = presence.subscribe(report);
  const stopHub = hub.watchLink((state) => {
    hubLink = state;
    report();
  });
  return () => {
    stopPresence();
    stopHub();
  };
}

export function installPublicMarketRoutes(
  socket: Pick<MarketSocket, "routeFeeds" | "routeBars" | "routeWatch">,
  fallback: { readonly feeds: FeedRoute; readonly bars: BarRoute; readonly hub: SubscribableHub | null },
  direct: DirectEngine | null,
): void {
  socket.routeBars(direct ? directBarRoute(direct, fallback.bars, serverPastBars) : fallback.bars);
  socket.routeFeeds(direct ? directFeedRoute(direct, fallback.feeds) : fallback.feeds);
  socket.routeWatch(publicWatchRoute({ hub: fallback.hub, direct }));
}

export function dayQuoteSource(hub: Pick<HubFeed, "subscribe"> | null, direct: DirectEngine | null): QuoteSource | null {
  if (direct === null) return hub;
  const source = directQuoteSource(direct, hub);
  return { subscribe: (ref, handler) => source.subscribe(ref, handler, { priority: WANT_PRIORITY.other }) };
}

export function publicBarFallback(hubRoute: BarRoute | null, hub: Pick<HubFeed, "subscribe"> | null, direct: DirectEngine | null): BarRoute {
  const rest = restBarRoute();
  const index = direct !== null ? directQuoteSource(direct, hub) : hub && { subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => hub.subscribe(ref, handler) };
  const polling = index === null ? rest : indexBarRoute(index, rest);
  if (hubRoute === null || hub === null) return polling;
  return barRouteWithFallback(combinedBarsOnly(hubRoute), barRouteWithFallback(hubBarsOrPolling(hub, hubRoute, rest), polling));
}

export function bindEnginePort(runtime: Pick<DirectRuntime, "start" | "stop">, account: AccountStatusSource): () => void {
  let on = false;
  const apply = (status: AccountStatus | null) => {
    const next = status?.state === "signed_in";
    if (next === on) return;
    on = next;
    if (next) runtime.start();
    else runtime.stop();
  };
  apply(account.getState().status);
  const stop = account.subscribe((state) => apply(state.status));
  return () => {
    stop();
    if (on) runtime.stop();
    on = false;
  };
}

let directRuntime: DirectRuntime | null = null;
let workspaceSeats: WorkspaceSeats = NO_WORKSPACE_SEATS;
let stopEnginePortGate: (() => void) | null = null;
let stopPublicViGate: (() => void) | null = null;
let stopPublicWhaleGate: (() => void) | null = null;
let stopPublicRealtimeGate: (() => void) | null = null;

const serverNowSeconds = (): UnixSeconds => Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);

export function keepWorkspaceSeats(seats: WorkspaceSeats): void {
  workspaceSeats = seats;
  directRuntime?.engine.wants.keepWorkspace(seats);
}

export function startRealtime(mode: ServerModeKind): void {
  stopPublicViGate?.();
  stopPublicViGate = null;
  stopPublicWhaleGate?.();
  stopPublicWhaleGate = null;
  stopPublicRealtimeGate?.();
  stopPublicRealtimeGate = null;
  stopEnginePortGate?.();
  stopEnginePortGate = null;
  if (mode === "local") {
    marketSocket.routeBars(hubBars);
    marketSocket.routeFeeds(hubFeeds);
    marketSocket.routeWatch(null);
    marketSocket.routeVi(null);
    marketSocket.routeWhales(null);
    liveDays.route(null);
    return marketSocket.start();
  }
  const vault = readDirectEnabled() ? readVaultLocation() : null;
  if (vault !== null) directRuntime ??= startEnginePort(vault, () => serverNow(useServerClock.getState().serverTimeOrigin));
  const direct = vault !== null ? directRuntime : null;
  direct?.engine.wants.keepWorkspace(workspaceSeats);
  installPublicMarketRoutes(
    marketSocket,
    { feeds: feedRouteWithFallback(hubFeeds, restFeedRoute()), bars: publicBarFallback(hubVenueBars, hubFeed, direct?.engine ?? null), hub: hubFeed },
    direct?.engine ?? null,
  );
  liveDays.route(dayQuoteSource(hubFeed, direct?.engine ?? null));
  if (direct) stopEnginePortGate = bindEnginePort(direct, useAccountStore);
  marketSocket.serveWithoutSocket(serverNowSeconds());
  stopPublicRealtimeGate = bindPublicRealtime(marketSocket, hubFeed, useKeyPresenceStore, serverNowSeconds);
  stopPublicViGate = bindPublicViRoute(marketSocket, hubFeed, useAccountStore);
  stopPublicWhaleGate = bindPublicWhaleRoute(marketSocket, hubFeed, useAccountStore);
}

export const quoteBook = new QuoteBook({ socket: marketSocket, fetchQuotePages, now: () => serverNow(useServerClock.getState().serverTimeOrigin) });
export const openingExpected = new OpeningExpectedBook(() => directRuntime?.engine.feed ?? null);
export const viBook = new ViBook(marketSocket);
export const expectedHistoryStore = new ExpectedHistoryStore(marketSocket, viBook);
export const whaleBook = new WhaleBook(marketSocket);

quoteBook.setVenue(useUiStore.getState().prefs.venue);
marketSocket.onQuotes((event) => {
  if (event.type !== "quotes") useRealtimeStopsStore.getState().reportLimitedQuotes(event.type === "watch_limited" ? event.symbols : []);
});
useUiStore.subscribe((state) => quoteBook.setVenue(state.prefs.venue));

export const useRealtimeStore = create<{ connection: Connection }>()(() => ({ connection: { socket: "connecting" } }));

marketSocket.watch((connection) => useRealtimeStore.setState({ connection }));
