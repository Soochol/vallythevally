import { fetchSymbolInfo } from "../api/queries";
import { browserPageLife } from "../feed/client";
import { bindDeviceKey, browserDeviceSigner, fetchTicket } from "../feed/ticket";
import { readVaultLocation } from "../vault-client/config";
import { GatewayClient, type GatewayWorkerLink } from "./client";
import { closedGatewayLink, closedPageLife } from "./closed";
import { readGatewaySocketUrl } from "./config";
import { GatewayHub } from "./hub";
import { setUserKeyBars } from "../api/bars";
import { GatewayBars } from "./bars";
import { readDirectEnabled } from "../feed/direct/config";
import { createOrderFence } from "../features/order/unresolved";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { browserCommands, browserMargins, GatewayOrders } from "./orders";
import { type GatewayTabMessage, type GatewayWorkerMessage, TAB_HEARTBEAT_MS } from "./protocol";
import { browserGatewayDeps } from "./socket";
import { DirectCaller, installedEngineCaller } from "./transport";
import { applyThroughWatch, browserLedgerAudit, installedLedgerWatch } from "./unresolvedWatch";

export interface GatewayRuntime {
  readonly client: GatewayClient;
  readonly bars: GatewayBars;
  readonly orders: GatewayOrders;
}

function portLink(port: MessagePort): GatewayWorkerLink {
  return {
    post: (message) => port.postMessage(message),
    listen: (handler) => {
      port.onmessage = (event: MessageEvent<GatewayWorkerMessage>) => handler(event.data);
      port.start();
    },
  };
}

function sharedWorkerLink(): GatewayWorkerLink {
  const worker = new SharedWorker(new URL("./worker.ts", import.meta.url), { type: "module", name: "tikk-gateway" });
  return portLink(worker.port);
}

function inPageLink(): GatewayWorkerLink {
  const hub = new GatewayHub(browserGatewayDeps());
  setInterval(() => hub.sweep(), TAB_HEARTBEAT_MS);
  const channel = new MessageChannel();
  const tab = { post: (message: GatewayWorkerMessage) => channel.port2.postMessage(message) };
  channel.port2.onmessage = (event: MessageEvent<GatewayTabMessage>) => hub.receive(tab, event.data);
  channel.port2.start();
  return portLink(channel.port1);
}

function cachedNames(): (code: string) => Promise<string> {
  const names = new Map<string, Promise<string>>();
  return (code) => {
    let name = names.get(code);
    if (!name) {
      name = fetchSymbolInfo(code).then(
        (info) => info.name,
        () => {
          names.delete(code);
          return code;
        },
      );
      names.set(code, name);
    }
    return name;
  };
}

function runtimeOver(client: GatewayClient, signer: ReturnType<typeof browserDeviceSigner>): GatewayRuntime {
  return {
    client,
    bars: new GatewayBars(client),
    orders: new GatewayOrders({
      gateway: client,
      commands: browserCommands(),
      margins: browserMargins(),
      signer,
      now: () => Date.now(),
      nameOf: cachedNames(),
      noteOf: (key) => installedEngineCaller()?.takeNote(key),
      fence: createOrderFence({ engineRoute: () => false }),
      audit: browserLedgerAudit(),
      bind: () => bindDeviceKey(signer, fetch, () => Date.now()),
    }),
  };
}

function directRuntimeOver(client: GatewayClient, signer: ReturnType<typeof browserDeviceSigner>): GatewayRuntime {
  const caller = new DirectCaller({
    engine: installedEngineCaller,
    engineReady: () => useKeyPresenceStore.getState().engine === "ready",
    appOnlyRows: () =>
      useKeyPresenceStore
        .getState()
        .appOnlyAccounts.flatMap((row) => (row.brokerAccount === null ? [] : [{ target: { broker: row.broker, brokerAccount: row.brokerAccount }, label: row.alias }])),
  });
  return {
    client,
    bars: new GatewayBars(client),
    orders: new GatewayOrders({
      gateway: caller,
      commands: browserCommands(),
      margins: browserMargins(),
      signer,
      now: () => Date.now(),
      nameOf: cachedNames(),
      noteOf: (key) => installedEngineCaller()?.takeNote(key),
      fence: createOrderFence({
        engineRoute: (target) => installedEngineCaller()?.knows(target) ?? false,
        ask: (key) => void installedLedgerWatch()?.refresh([key]),
        heard: (version) => installedEngineCaller()?.transport.heard(version),
        apply: (ledger) => applyThroughWatch(ledger, (version) => installedEngineCaller()?.transport.heard(version)),
        now: () => Date.now(),
      }),
      audit: browserLedgerAudit(),
      bind: () => bindDeviceKey(signer, fetch, () => Date.now()),
    }),
  };
}

export function startGateway(url: string): GatewayRuntime {
  const signer = browserDeviceSigner();
  const link = typeof SharedWorker === "function" ? sharedWorkerLink() : inPageLink();
  const client = new GatewayClient(link, async () => ({ url, ticket: (await fetchTicket(signer, "gw")).ticket }), browserPageLife());
  return runtimeOver(client, signer);
}

export function startClosedGateway(): GatewayRuntime {
  const client = new GatewayClient(closedGatewayLink(), () => Promise.reject(new Error("닫힌 게이트웨이는 입장권을 받지 않는다")), closedPageLife);
  return directRuntimeOver(client, browserDeviceSigner());
}

export type RuntimeKind = "gateway" | "closed" | "none";

export function runtimeKindOf(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): RuntimeKind {
  if (readDirectEnabled(doc)) return readVaultLocation(doc) !== null ? "closed" : "none";
  return readGatewaySocketUrl(doc) !== null ? "gateway" : "none";
}

let runtime: GatewayRuntime | null | undefined;

setUserKeyBars((query) => (readDirectEnabled() ? null : (gatewayRuntime()?.bars.page(query) ?? null)));

export function gatewayRuntime(): GatewayRuntime | null {
  if (runtime === undefined) {
    const kind = runtimeKindOf();
    const url = readGatewaySocketUrl();
    runtime = kind === "gateway" && url !== null ? startGateway(url) : kind === "closed" ? startClosedGateway() : null;
  }
  return runtime;
}
