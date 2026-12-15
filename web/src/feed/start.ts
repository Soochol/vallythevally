import { installDirectMarketRoute } from "../api/http";
import { isBrokerDirectHere, isDesktopApp } from "../shell";
import { browserTransportDeps, EngineCaller, EngineTransport, installEngineCaller } from "../orders/transport";
import { browserLedgerAudit, installLedgerWatch, watchLedger } from "../orders/unresolvedWatch";
import { directKiwoomUsable, directUsable, liveDirectSeats, seatDirectLive, useKeyPresenceStore } from "../stores/keyPresence";
import type { VaultLocation } from "../vault-client/config";
import { HubFeed, browserPageLife, type WorkerLink } from "./client";
import { EngineFeed } from "./direct/engineFeed";
import { createDirectControls, installDirectControls } from "./direct/controls";
import { lightAwarePresence, lightMode } from "./direct/lightMode";
import { browserKeyOwnerDeps, KeyOwnerCoordinator } from "./direct/keyOwner";
import { DirectMarketClient } from "./direct/marketClient";
import { serverPastBars } from "./direct/pastBars";
import { browserEnginePortDeps, EnginePort } from "./enginePort";
import type { DirectEngine } from "./router";
import { browserSeatWantsDeps, SeatWants } from "./seats";
import { FeedHub } from "./hub";
import { TAB_HEARTBEAT_MS, type TabMessage, type WorkerMessage } from "./protocol";
import { browserHubDeps } from "./socket";
import { browserDeviceSigner, fetchRtTicket } from "./ticket";

function portLink(port: MessagePort): WorkerLink {
  return {
    post: (message) => port.postMessage(message),
    listen: (handler) => {
      port.onmessage = (event: MessageEvent<WorkerMessage>) => handler(event.data);
      port.start();
    },
  };
}

function sharedWorkerLink(): WorkerLink {
  const worker = new SharedWorker(new URL("./worker.ts", import.meta.url), { type: "module", name: "tikk-feed" });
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

export function startHubFeed(url: string): HubFeed {
  const signer = browserDeviceSigner();
  const link = typeof SharedWorker === "function" ? sharedWorkerLink() : inPageLink();
  return new HubFeed(link, async () => ({ url, ticket: await fetchRtTicket(signer) }), browserPageLife());
}

export interface DirectRuntime {
  readonly engine: DirectEngine;
  start(): void;
  stop(): void;
}

export function startEnginePort(vault: VaultLocation, now: () => number = Date.now): DirectRuntime {
  const presence = useKeyPresenceStore;
  const port = new EnginePort(browserEnginePortDeps(vault));
  const feed = new EngineFeed({ past: serverPastBars, now });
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
  const wants = new SeatWants((symbols, hiddenSymbols) => port.setWants(symbols, hiddenSymbols), browserSeatWantsDeps);
  wants.suspend(lightMode.on());
  lightMode.subscribe(() => wants.suspend(lightMode.on()));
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
    keys: (keys, appOnly) => {
      presence.getState().receiveKeys(keys, appOnly);
      owner.keys(keys);
    },
    event: (event) => presence.getState().receiveEvent(event),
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
  let stopAccumulate: (() => void) | null = null;
  let unsubEarlyAccumulate: (() => void) | null = null;
  let accumulateEpoch = 0;
  return {
    engine: {
      feed,
      presence: lightAwarePresence({ direct: (symbol) => seatDirectLive(presence.getState(), symbol), subscribe: (listener) => presence.subscribe(listener) }, lightMode),
      wants,
    },
    start: () => {
      activate();
      owner.start();
      port.start();
      if (isDesktopApp()) {
        const myEpoch = ++accumulateEpoch;
        stopAccumulate?.();
        stopAccumulate = null;
        unsubEarlyAccumulate?.();
        const buffered: import("./enginePort").EngineReply[] = [];
        unsubEarlyAccumulate = port.subscribe({
          reply: (reply) => {
            if (reply.type === "accumulate_event" || reply.type === "accumulate_result") buffered.push(reply);
          },
        });
        void import("../accumulate-engine/appBridge")
          .then(({ attachDesktopAccumulateBridge }) => {
            if (accumulateEpoch !== myEpoch) return;
            unsubEarlyAccumulate?.();
            unsubEarlyAccumulate = null;
            stopAccumulate = attachDesktopAccumulateBridge(port, { now }, buffered);
          })
          .catch(() => {
            if (accumulateEpoch !== myEpoch) return;
            unsubEarlyAccumulate?.();
            unsubEarlyAccumulate = null;
          });
      }
    },
    stop: () => {
      active = false;
      accumulateEpoch += 1;
      unsubEarlyAccumulate?.();
      unsubEarlyAccumulate = null;
      stopAccumulate?.();
      stopAccumulate = null;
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
