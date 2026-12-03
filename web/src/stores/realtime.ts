import { create } from "zustand";
import { type Connection, MarketSocket, sameOriginWsUrl } from "../api/socket";
import { fetchQuotePages } from "../api/userData";
import { receiveCollectorDaemon } from "../features/collector-board/alerts";
import { readFeedHubUrl } from "../feed/config";
import { hubBarRoute, hubFeedRoute } from "../feed/legacy";
import { hubWatchRoute } from "../feed/quotes";
import { startHubFeed } from "../feed/start";
import { hubViRoute } from "../feed/vi";
import type { AccountStatus } from "../api/generated/AccountStatus";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import type { HubFeed } from "../feed/client";
import { barRouteWithFallback, feedRouteWithFallback, restBarRoute, restFeedRoute, restWatchRoute } from "../public-mode/restFeeds";
import { serverNow, useServerClock } from "./serverClock";
import { receiveAccountPush, useAccountStore } from "./account";
import { receiveKiwoomLinkPush, receiveMarketSourcePush } from "./kiwoomLink";
import { QuoteBook } from "./quoteBook";
import { receiveSetupChanged } from "./setupChange";
import { useUiStore } from "./ui";
import { ExpectedHistoryStore } from "./expectedHistory";
import { ViBook } from "./viBook";
import { WhaleBook } from "./whaleBook";

export const marketSocket = new MarketSocket({ url: () => sameOriginWsUrl(location), onKiwoomLink: receiveKiwoomLinkPush, onMarketSource: receiveMarketSourcePush, onAccount: receiveAccountPush, onSetupChanged: receiveSetupChanged, onCollectorDaemon: receiveCollectorDaemon });

const feedHubUrl = readFeedHubUrl();
const hubFeed = feedHubUrl ? startHubFeed(feedHubUrl) : null;
const hubFeeds = hubFeed ? hubFeedRoute(hubFeed) : null;
const hubBars = hubFeed ? hubBarRoute(hubFeed) : null;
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

let stopPublicViGate: (() => void) | null = null;

export function startRealtime(mode: ServerModeKind): void {
  stopPublicViGate?.();
  stopPublicViGate = null;
  if (mode === "local") return marketSocket.start();
  marketSocket.routeBars(barRouteWithFallback(hubBars, restBarRoute()));
  marketSocket.routeFeeds(feedRouteWithFallback(hubFeeds, restFeedRoute()));
  const restWatch = restWatchRoute();
  marketSocket.routeWatch(hubFeed ? hubWatchRoute(hubFeed, restWatch) : restWatch);
  marketSocket.serveWithoutSocket(Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000));
  stopPublicViGate = bindPublicViRoute(marketSocket, hubFeed, useAccountStore);
}

export const quoteBook = new QuoteBook({ socket: marketSocket, fetchQuotePages });
export const viBook = new ViBook(marketSocket);
export const expectedHistoryStore = new ExpectedHistoryStore(marketSocket, viBook);
export const viExpectedStore = expectedHistoryStore;
export const whaleBook = new WhaleBook(marketSocket);

quoteBook.setVenue(useUiStore.getState().prefs.venue);
useUiStore.subscribe((state) => quoteBook.setVenue(state.prefs.venue));

export const useRealtimeStore = create<{ connection: Connection }>()(() => ({ connection: { socket: "connecting" } }));

marketSocket.watch((connection) => useRealtimeStore.setState({ connection }));
