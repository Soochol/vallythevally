import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { installedEngineCaller } from "../../gateway/transport";
import { gatewayRuntime } from "../../gateway/start";
import { readDirectEnabled } from "../../feed/direct/config";
import { accountSignatureOf, useKeyPresenceStore } from "../../stores/keyPresence";
import { quoteBook } from "../../stores/realtime";
import { type AccountView, type PortfolioDeps, PortfolioAccounts, type PortfolioSnapshot } from "./accounts";
import { type Connection, engineConnection, gatewayConnection, shownConnection } from "./connection";
import { useGatewayStatus } from "./gatewayStatus";

const browserDeps: PortfolioDeps = {
  orders: () => gatewayRuntime()?.orders ?? null,
  watch: (target, onUpdate) => {
    const engine = installedEngineCaller();
    if (engine?.knows(target)) return engine.watch(target, onUpdate);
    return gatewayRuntime()?.client.watch(target, () => onUpdate()) ?? (() => {});
  },
  directOn: () => readDirectEnabled(),
  now: () => Date.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const portfolio = new PortfolioAccounts(browserDeps);
let holders = 0;

function acquire(): void {
  holders += 1;
  if (holders === 1) void portfolio.start();
}

function release(): void {
  holders -= 1;
  if (holders === 0) portfolio.stop();
}

export function reloadWhenLinkOpens(watchLink: ((listener: (view: { readonly link: string }) => void) => () => void) | undefined, reload: () => void): () => void {
  let previous: string | null = null;
  const stop = watchLink?.((view) => {
    if (view.link === "open" && previous !== null && previous !== "open") reload();
    previous = view.link;
  });
  return stop ?? (() => undefined);
}

export function usePortfolioAccounts(): PortfolioSnapshot {
  const signature = useKeyPresenceStore(accountSignatureOf);
  const seen = useRef(signature);
  useEffect(() => {
    acquire();
    return release;
  }, []);
  useEffect(() => {
    const client = gatewayRuntime()?.client;
    return reloadWhenLinkOpens(client === undefined ? undefined : (listener) => client.watchLink(listener), () => {
      if (holders > 0) void portfolio.reload();
    });
  }, []);
  useEffect(() => {
    if (seen.current === signature) return;
    seen.current = signature;
    if (holders > 0) void portfolio.reload();
  }, [signature]);
  return useSyncExternalStore(portfolio.subscribe, portfolio.getSnapshot);
}

export function useConnections(accounts: readonly AccountView[]): Readonly<Record<string, Connection>> {
  const engine = useKeyPresenceStore((state) => state.engine);
  const keys = useKeyPresenceStore((state) => state.keys);
  const pool = useKeyPresenceStore((state) => state.pool);
  const gateway = useGatewayStatus();
  return useMemo(() => {
    const connections: Record<string, Connection> = {};
    for (const view of accounts) {
      const key = keys.find((item) => item.broker === view.broker && item.account === view.target.brokerAccount);
      const base = key === undefined ? gatewayConnection(gateway.link, gateway.sessions[view.broker]) : engineConnection(key, pool, engine);
      connections[view.ref] = shownConnection(base, view.failed);
    }
    return connections;
  }, [accounts, keys, pool, engine, gateway]);
}

export const quoteLease = (codes: readonly string[]): (() => void) => quoteBook.lease([...codes]);
