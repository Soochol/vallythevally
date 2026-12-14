import { fetchSymbolInfo } from "../api/queries";
import { readDirectEnabled } from "../feed/direct/config";
import { bindDeviceKey, browserDeviceSigner } from "../feed/ticket";
import { readVaultLocation } from "../vault-client/config";
import { GatewayClient } from "./client";
import { closedGatewayLink, closedPageLife } from "./closed";
import { createOrderFence } from "./order/unresolved";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { browserCommands, browserMargins, GatewayOrders } from "./orders";
import { DirectCaller, installedEngineCaller } from "./transport";
import { applyThroughWatch, browserLedgerAudit, installedLedgerWatch } from "./unresolvedWatch";

export interface GatewayRuntime {
  readonly client: GatewayClient;
  readonly orders: GatewayOrders;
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
        apply: (ledger) => applyThroughWatch(ledger, (version) => installedEngineCaller()?.transport.heard(version)),
        now: () => Date.now(),
      }),
      audit: browserLedgerAudit(),
      bind: () => bindDeviceKey(signer, fetch, () => Date.now()),
    }),
  };
}

export function startClosedGateway(): GatewayRuntime {
  const client = new GatewayClient(closedGatewayLink(), () => Promise.reject(new Error("닫힌 게이트웨이는 입장권을 받지 않는다")), closedPageLife);
  return directRuntimeOver(client, browserDeviceSigner());
}

export type RuntimeKind = "closed" | "none";

export function runtimeKindOf(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): RuntimeKind {
  return readDirectEnabled(doc) && readVaultLocation(doc) !== null ? "closed" : "none";
}

let runtime: GatewayRuntime | null | undefined;

export function gatewayRuntime(): GatewayRuntime | null {
  if (runtime === undefined) {
    runtime = runtimeKindOf() === "closed" ? startClosedGateway() : null;
  }
  return runtime;
}
