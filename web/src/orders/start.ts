import { fetchSymbolInfo } from "../api/queries";
import { readDirectEnabled } from "../feed/direct/config";
import { bindDeviceKey, browserDeviceSigner } from "../feed/ticket";
import { readVaultLocation } from "../vault-client/config";
import { createOrderFence } from "./order/unresolved";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { browserCommands, browserFunding, DirectOrders } from "./orders";
import { DirectCaller, installedEngineCaller } from "./transport";
import { applyThroughWatch, browserLedgerAudit, installedLedgerWatch } from "./unresolvedWatch";

export interface OrdersRuntime {
  readonly orders: DirectOrders;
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

function startDirectOrders(): OrdersRuntime {
  const signer = browserDeviceSigner();
  const caller = new DirectCaller({
    engine: installedEngineCaller,
    engineReady: () => useKeyPresenceStore.getState().engine === "ready",
    appOnlyRows: () =>
      useKeyPresenceStore
        .getState()
        .appOnlyAccounts.flatMap((row) => (row.brokerAccount === null ? [] : [{ target: { broker: row.broker, brokerAccount: row.brokerAccount }, label: row.alias }])),
  });
  return {
    orders: new DirectOrders({
      gateway: caller,
      commands: browserCommands(),
      funding: browserFunding(),
      signer,
      now: () => Date.now(),
      nameOf: cachedNames(),
      noteOf: (key) => installedEngineCaller()?.takeNote(key),
      queryNoteOf: (key) => installedEngineCaller()?.takeQueryNote(key),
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

export function directOrdersEnabled(doc: Pick<Document, "querySelector"> | null = typeof document === "undefined" ? null : document): boolean {
  return readDirectEnabled(doc) && readVaultLocation(doc) !== null;
}

let runtime: OrdersRuntime | null | undefined;

export function ordersRuntime(): OrdersRuntime | null {
  if (runtime === undefined) {
    runtime = directOrdersEnabled() ? startDirectOrders() : null;
  }
  return runtime;
}

export function resetOrdersRuntime(): void {
  runtime = undefined;
}
