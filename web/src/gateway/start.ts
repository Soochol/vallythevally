import { fetchSymbolInfo } from "../api/queries";
import { browserPageLife } from "../feed/client";
import { browserDeviceSigner, fetchTicket } from "../feed/ticket";
import { GatewayClient, type GatewayWorkerLink } from "./client";
import { readGatewaySocketUrl } from "./config";
import { GatewayHub } from "./hub";
import { setUserKeyBars } from "../api/bars";
import { GatewayBars } from "./bars";
import { readDirectEnabled } from "../feed/direct/config";
import { createOrderFence } from "../features/order/unresolved";
import { browserCommands, browserMargins, GatewayOrders } from "./orders";
import { type GatewayTabMessage, type GatewayWorkerMessage, TAB_HEARTBEAT_MS } from "./protocol";
import { browserGatewayDeps } from "./socket";
import { installedEngineCaller, RoutedCaller } from "./transport";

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

export function startGateway(url: string): GatewayRuntime {
  const signer = browserDeviceSigner();
  const link = typeof SharedWorker === "function" ? sharedWorkerLink() : inPageLink();
  const client = new GatewayClient(link, async () => ({ url, ticket: (await fetchTicket(signer, "gw")).ticket }), browserPageLife());
  const routed = new RoutedCaller(client, { engine: installedEngineCaller, directOn: readDirectEnabled, setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) });
  return { client, bars: new GatewayBars(client), orders: new GatewayOrders({ gateway: routed, commands: browserCommands(), margins: browserMargins(), signer, now: () => Date.now(), nameOf: cachedNames(), noteOf: (key) => installedEngineCaller()?.takeNote(key), fence: createOrderFence((target) => readDirectEnabled() && (installedEngineCaller()?.knows(target) ?? false)) }) };
}

let runtime: GatewayRuntime | null | undefined;

setUserKeyBars((query) => gatewayRuntime()?.bars.page(query) ?? null);

export function gatewayRuntime(): GatewayRuntime | null {
  if (runtime === undefined) {
    const url = readGatewaySocketUrl();
    runtime = url ? startGateway(url) : null;
  }
  return runtime;
}
