import type { PersistedAccumulateState } from "../../accumulate-engine/persistedState";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { VaultAccountId } from "../config";
import type { VaultFailure } from "../protocol";
import type { BatcherDeps, BatcherTiming } from "./batcher";
import type { AccumulateHookFactory } from "./accumulateHook";
import type { EngineEndpoints } from "./endpoints";
import type { EngineKeySource, VaultBroadcastMessage } from "./keys";
import type { KisBridgeConfig } from "./kisBridge";
import type { MarketQueryTarget } from "./marketQueries";
import type { ModuleRelay } from "./moduleRelay";
import type { OrderAudit } from "./orderAudit";
import type { OrderTarget, RetiredOrderStorage } from "./orderDesk";
import type { OrderTiming, WorkerToApp, WorkerToControl } from "./portProtocol";
import type { QueryTarget } from "./queries";
import type { EngineEvent, EngineMarketQueryOutcome } from "./types";

export interface ControlPort {
  postMessage(message: WorkerToControl): void;
}

export interface AppPort {
  postMessage(message: WorkerToApp, transfer?: Transferable[]): void;
}

export interface RunningEngine {
  command(command: import("./types").EngineCommandWire): void;
  setKisBridge?(bridge: KisBridgeConfig | null): void;
  dispose(): void;
}

export interface WorkerStore extends EngineKeySource, RetiredOrderStorage {
  saveEngineDisabledKeys(fingerprints: readonly string[]): Promise<void>;
  accumulateState?(): Promise<unknown | null>;
  saveAccumulateState?(state: PersistedAccumulateState): Promise<void>;
}

export interface EngineStartHooks {
  readonly measure: () => boolean;
  readonly epochNow: () => number;
  readonly beforeOrderSend: (key: string) => Promise<boolean>;
  readonly onOrderSend: (key: string, atMs: number) => void;
  readonly kisBridge?: KisBridgeConfig | null;
}

export type VaultSignal = VaultBroadcastMessage;

export interface ServiceDeps extends BatcherDeps {
  readonly epochNow?: () => number;
  readonly ownEngine: () => Promise<boolean>;
  readonly waitEngineOwnership?: () => Promise<boolean>;
  readonly startEngine: (
    bytes: ArrayBuffer,
    endpoints: EngineEndpoints,
    onEvent: (event: EngineEvent) => void,
    onMarket: (batch: Uint8Array, timing?: BatcherTiming) => void,
    hooks: EngineStartHooks,
  ) => Promise<RunningEngine>;
  readonly openStore: (account: VaultAccountId) => Promise<WorkerStore>;
  readonly createAudit: (auditOrigin: string) => OrderAudit;
  readonly checkPublicIp?: () => Promise<string | null>;
  readonly watchTab?: (lockName: string, onGone: () => void) => () => void;
  readonly onVaultChange?: (onSignal: (signal: VaultSignal) => void) => () => void;
  readonly accumulate?: AccumulateHookFactory | null;
}

export type PortTarget = OrderTarget & QueryTarget;
export type AppPortTarget = PortTarget & MarketQueryTarget;

export interface AppPortState {
  windows: readonly string[];
  hidden: boolean;
  wants: readonly string[];
  held: readonly string[];
  wantSet: ReadonlySet<string>;
  tabLock: string | null;
  measure: boolean;
  cancelWatch: (() => void) | null;
  readonly target: AppPortTarget;
}

export type Stage =
  | { readonly name: "idle" }
  | { readonly name: "other_engine" }
  | { readonly name: "loading"; readonly relay: ModuleRelay<{ type: "need_module" }, ControlPort>; readonly waitingApps: Set<AppPort> }
  | { readonly name: "running"; readonly engine: RunningEngine };

export const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };
export const MARKET_NOT_CONNECTED: EngineMarketQueryOutcome = { status: "err", reason: "not_connected" };

export function makeTarget(port: AppPort, measure: () => boolean): AppPortTarget {
  return {
    orderResult: (id, key, outcome, text, timing?: OrderTiming) =>
      port.postMessage({
        type: "order_result",
        id,
        key,
        outcome,
        ...(text === undefined ? {} : { text }),
        ...(measure() && timing !== undefined ? { timing } : {}),
      }),
    queryResult: (id, outcome, text) => port.postMessage({ type: "query_result", id, outcome, ...(text === undefined ? {} : { text }) }),
    marketQueryResult: (id, outcome) => port.postMessage({ type: "market_query_result", id, outcome }),
    failed: (id, code: VaultFailure) => port.postMessage({ type: "failed", id, code }),
  };
}
