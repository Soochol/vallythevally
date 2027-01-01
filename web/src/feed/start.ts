import { installDirectMarketRoute } from "../api/http";
import { isBrokerDirectHere } from "../shell";
import { browserTransportDeps, EngineCaller, EngineTransport, installEngineCaller } from "../orders/transport";
import { browserLedgerAudit, installLedgerWatch, watchLedger } from "../orders/unresolvedWatch";
import { useAppUpdateStore } from "../stores/appUpdate";
import { useRelayLimitsStore } from "../stores/relayLimits";
import { directKiwoomUsable, directUsable, liveDirectSeats, seatDirectLive, startsKiwoomReconnect, tossDirectOnly, useKeyPresenceStore } from "../stores/keyPresence";
import { wallNow } from "../api/serverClock";
import { keepReconnect } from "../persist/reconnectsToday";
import type { VaultLocation } from "../vault-client/config";
import { accountLink, browserAccountLinkDeps } from "./accountLink";
import { HubFeed, browserPageLife, type HiddenRelease, type WorkerLink } from "./client";
import { EngineFeed } from "./direct/engineFeed";
import { createDirectControls, installDirectControls } from "./direct/controls";
import { browserKeyOwnerDeps, KeyOwnerCoordinator } from "./direct/keyOwner";
import { DirectMarketClient } from "./direct/marketClient";
import { browserEnginePortDeps, EnginePort } from "./enginePort";
import type { DirectEngine } from "./router";
import { browserSeatWantsDeps, SeatWants } from "./seats";
import { FeedHub } from "./hub";
import { TAB_HEARTBEAT_MS, type TabMessage, type TicketHolder, type WorkerMessage } from "./protocol";
import { browserHubDeps } from "./socket";
import { browserDeviceSigner, fetchRtTicket, fetchVisitorTicket } from "./ticket";

function portLink(port: MessagePort): WorkerLink {
  return {
    post: (message) => port.postMessage(message),
    listen: (handler) => {
      port.onmessage = (event: MessageEvent<WorkerMessage>) => handler(event.data);
      port.start();
    },
  };
}

export const VISITOR_HIDDEN_RELEASE_MS = 10 * 60_000;

function sharedWorkerLink(name: string): WorkerLink {
  const worker = new SharedWorker(new URL("./worker.ts", import.meta.url), { type: "module", name });
  return portLink(worker.port);
}

function inPageLink(): WorkerLink {
  const hub = new FeedHub(browserHubDeps());
  setInterval(() => hub.sweep(), TAB_HEARTBEAT_MS);
  const channel = new MessageChannel();
  channel.port2.onmessage = (event: MessageEvent<TabMessage>) => hub.receive(tab, event.data);
  const tab = { post: (message: WorkerMessage) => channel.port2.postMessage(message) };
  channel.port2.start();
  return portLink(channel.port1);
}

function startFeed(openShared: () => WorkerLink, url: string, ticket: () => Promise<string>, holder: TicketHolder, hiddenRelease: HiddenRelease | null): HubFeed {
  const link = typeof SharedWorker === "function" ? openShared() : inPageLink();
  const feed = new HubFeed(link, async () => ({ url, ticket: await ticket(), holder }), browserPageLife(), hiddenRelease);
  feed.watchOutdated(() => useAppUpdateStore.getState().note("feed"));
  return feed;
}

export function startHubFeed(url: string): HubFeed {
  const signer = browserDeviceSigner();
  return startFeed(() => accountLink(browserAccountLinkDeps(sharedWorkerLink)), url, () => fetchRtTicket(signer), "account", null);
}

export function startVisitorHubFeed(url: string): HubFeed {
  const feed = startFeed(() => sharedWorkerLink("tikk-feed-visitor"), url, () => fetchVisitorTicket(), "visitor", {
    afterMs: VISITOR_HIDDEN_RELEASE_MS,
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  feed.watchSymbolLimit((symbols) => useRelayLimitsStore.getState().noteVisitorSymbols(symbols));
  return feed;
}

export interface DirectRuntime {
  readonly engine: DirectEngine;
  start(): void;
  stop(): void;
}

export function startEnginePort(vault: VaultLocation, now: () => number = Date.now): DirectRuntime {
  const presence = useKeyPresenceStore;
  const port = new EnginePort(browserEnginePortDeps(vault));
  const feed = new EngineFeed({ now });
  const transport = new EngineTransport(port, browserTransportDeps());
  const caller = new EngineCaller(transport, {
    rows: () =>
      presence
        .getState()
        .keys.filter((key) => key.account !== null && isBrokerDirectHere(key.broker))
        .map((key) => ({ target: { broker: key.broker, brokerAccount: key.account! }, label: key.alias })),
  });
  let ledger: ReturnType<typeof watchLedger> | null = null;
  const openLedger = () =>
    watchLedger({
      events: (handler) => transport.onEvent(handler),
      audit: browserLedgerAudit(),
      heard: (version) => transport.heard(version),
      now: () => Date.now(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle as number),
    });
  const onVisible = () => {
    if (document.visibilityState === "visible") void ledger?.refresh();
  };
  const wants = new SeatWants((demand) => port.setWants(demand), browserSeatWantsDeps);
  const owner = new KeyOwnerCoordinator(browserKeyOwnerDeps(browserDeviceSigner()), port, (id, who, detail) => presence.getState().setOwner(id, who, detail), (version) => ledger?.versionHeard(version), () => void ledger?.refresh());
  const controls = createDirectControls(owner, port, { setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) });
  let marketClient: DirectMarketClient | null = null;
  let active = false;
  const activate = () => {
    if (active) return;
    active = true;
    installEngineCaller(caller);
    installDirectControls(controls);
    marketClient ??= new DirectMarketClient(port, {
      usable: () => directKiwoomUsable(presence.getState()),
      nowSec: () => Math.floor(now() / 1000),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle as number),
    });
    installDirectMarketRoute(marketClient);
    ledger ??= openLedger();
    installLedgerWatch(ledger);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
  };
  activate();
  port.subscribe({
    vault: (report) => presence.getState().setVault(report),
    state: (state) => {
      presence.getState().setEngine(state);
      owner.engineState(state);
      ledger?.engineUp(state === "ready");
    },
    heldByOldTab: (held) => presence.getState().setEngineHeldByOldTab(held),
    keys: (keys, appOnly) => {
      presence.getState().receiveKeys(keys, appOnly);
      owner.keys(keys);
    },
    event: (event) => {
      const reconnecting = startsKiwoomReconnect(presence.getState(), event);
      if (reconnecting) keepReconnect(wallNow());
      presence.getState().receiveEvent(event);
    },
    locked: () => owner.keys([]),
    keysRemoved: () => presence.getState().noteKeyRemoval(),
    market: (data) => feed.receiveMarket(data),
  });
  let lastSeats = presence.getState().seats;
  let lastSessions = presence.getState().sessions;
  let lastKeys = presence.getState().keys;
  let lastLive = directUsable(presence.getState());
  presence.subscribe((state) => {
    const live = directUsable(state);
    if (state.seats === lastSeats && state.sessions === lastSessions && state.keys === lastKeys && live === lastLive) return;
    lastSeats = state.seats;
    lastSessions = state.sessions;
    lastKeys = state.keys;
    lastLive = live;
    feed.setSeats(liveDirectSeats(state), live);
  });
  return {
    engine: {
      feed,
      presence: {
        direct: (symbol) => seatDirectLive(presence.getState(), symbol),
        directOnly: () => tossDirectOnly(presence.getState()),
        subscribe: (listener) => presence.subscribe(listener),
      },
      wants,
    },
    start: () => {
      activate();
      owner.start();
      port.start();
    },
    stop: () => {
      active = false;
      installEngineCaller(null);
      installDirectControls(null);
      installDirectMarketRoute(null);
      marketClient?.dispose();
      marketClient = null;
      port.stop();
      owner.stop();
      ledger?.stop();
      ledger = null;
      installLedgerWatch(null);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    },
  };
}
