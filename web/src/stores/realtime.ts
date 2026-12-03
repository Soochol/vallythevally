import { create } from "zustand";
import { type Connection, MarketSocket, sameOriginWsUrl } from "../api/socket";
import { fetchQuotePages } from "../api/userData";
import { receiveCollectorDaemon } from "../features/collector-board/alerts";
import { readFeedHubUrl } from "../feed/config";
import { hubBarRoute, hubFeedRoute } from "../feed/legacy";
import { hubWatchRoute } from "../feed/quotes";
import { startHubFeed } from "../feed/start";
import { hubViRoute } from "../feed/vi";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import { barRouteWithFallback, feedRouteWithFallback, restBarRoute, restFeedRoute, restWatchRoute } from "../public-mode/restFeeds";
import { serverNow, useServerClock } from "./serverClock";
import { receiveAccountPush } from "./account";
import { receiveKiwoomLinkPush, receiveMarketSourcePush } from "./kiwoomLink";
import { QuoteBook } from "./quoteBook";
import { receiveSetupChanged } from "./setupChange";
import { useUiStore } from "./ui";
import { ViBook } from "./viBook";
import { ViExpectedStore } from "./viExpectedStore";
import { WhaleBook } from "./whaleBook";

export const marketSocket = new MarketSocket({ url: () => sameOriginWsUrl(location), onKiwoomLink: receiveKiwoomLinkPush, onMarketSource: receiveMarketSourcePush, onAccount: receiveAccountPush, onSetupChanged: receiveSetupChanged, onCollectorDaemon: receiveCollectorDaemon });

const feedHubUrl = readFeedHubUrl();
const hubFeed = feedHubUrl ? startHubFeed(feedHubUrl) : null;
const hubFeeds = hubFeed ? hubFeedRoute(hubFeed) : null;
const hubBars = hubFeed ? hubBarRoute(hubFeed) : null;
marketSocket.routeFeeds(hubFeeds);
marketSocket.routeBars(hubBars);

export function startRealtime(mode: ServerModeKind): void {
  if (mode === "local") return marketSocket.start();
  marketSocket.routeBars(barRouteWithFallback(hubBars, restBarRoute()));
  marketSocket.routeFeeds(feedRouteWithFallback(hubFeeds, restFeedRoute()));
  const restWatch = restWatchRoute();
  marketSocket.routeWatch(hubFeed ? hubWatchRoute(hubFeed, restWatch) : restWatch);
  marketSocket.serveWithoutSocket(Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000));
  marketSocket.routeVi(hubFeed ? hubViRoute(hubFeed) : null);
}

export const quoteBook = new QuoteBook({ socket: marketSocket, fetchQuotePages });
export const viBook = new ViBook(marketSocket);
export const viExpectedStore = new ViExpectedStore(marketSocket, viBook);
export const whaleBook = new WhaleBook(marketSocket);

quoteBook.setVenue(useUiStore.getState().prefs.venue);
useUiStore.subscribe((state) => quoteBook.setVenue(state.prefs.venue));

export const useRealtimeStore = create<{ connection: Connection }>()(() => ({ connection: { socket: "connecting" } }));

marketSocket.watch((connection) => useRealtimeStore.setState({ connection }));
