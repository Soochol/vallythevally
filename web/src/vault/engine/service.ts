import type { PersistedAccumulateState } from "../../accumulate-engine/persistedState";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import { isBrokerAccount } from "../brokerKeys";
import { ENGINE_VERSION, type EngineAppCommand, type EngineKeyListing, type EnginePlace, type VaultFailure } from "../protocol";
import type { AccumulateHook, AccumulateHookFactory, AccumulateHost, AccumulateOrderOutcome } from "./accumulateHook";
import { MarketBatcher, type BatcherDeps, type BatcherTiming } from "./batcher";
import type { EngineEndpoints } from "./endpoints";
import { engineKeySet, setEngineKeyDisabled, type AppOnlyAccountListing, type EngineKeySource, type EngineWorkerKey } from "./keys";
import { parseKisBridgeConfig, type KisBridgeConfig } from "./kisBridge";
import { joinMarketItems, skimMarketBatch, type MarketItemRef } from "./marketWire";
import { ModuleRelay } from "./moduleRelay";
import type { OrderAudit } from "./orderAudit";
import { OrderDesk, type OrderTarget, type RetiredOrderStorage } from "./orderDesk";
import {
  APP_EVENT_TYPES,
  parseAppPortMessage,
  type ControlToWorker,
  type OrderTiming,
  type WorkerToApp,
  type WorkerToControl,
} from "./portProtocol";
import { QueryDesk, type QueryTarget } from "./queries";
import { ORDER_EVENT_TYPES, type EngineAccountQuery, type EngineAccountTarget, type EngineAppEvent, type EngineCommandWire, type EngineEvent, type EngineOrderEvent } from "./types";

export interface ControlPort {
  postMessage(message: WorkerToControl): void;
}

export interface AppPort {
  postMessage(message: WorkerToApp, transfer?: Transferable[]): void;
}

export interface RunningEngine {
  command(command: EngineCommandWire): void;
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

export type VaultSignal = "changed" | "lock";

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
  readonly openStore: () => Promise<WorkerStore>;
  readonly createAudit: (auditOrigin: string) => OrderAudit;
  readonly checkPublicIp?: () => Promise<string | null>;
  readonly watchTab?: (lockName: string, onGone: () => void) => () => void;
  readonly onVaultChange?: (onSignal: (signal: VaultSignal) => void) => () => void;
  readonly accumulate?: AccumulateHookFactory | null;
}

type PortTarget = OrderTarget & QueryTarget;

interface AppPortState {
  wants: readonly string[];
  wantSet: ReadonlySet<string>;
  tabLock: string | null;
  measure: boolean;
  cancelWatch: (() => void) | null;
  readonly target: PortTarget;
}

type Stage =
  | { readonly name: "idle" }
  | { readonly name: "other_engine" }
  | { readonly name: "loading"; readonly relay: ModuleRelay<{ type: "need_module" }, ControlPort>; readonly waitingApps: Set<AppPort> }
  | { readonly name: "running"; readonly engine: RunningEngine };

interface AppliedKey {
  readonly disabled: boolean;
  readonly credential: string;
}

const credentialOf = (key: EngineWorkerKey["key"]): string => JSON.stringify([key.broker, key.label, key.appKey, key.appSecret, key.htsId ?? null, key.accountNo ?? null]);

const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };

function makeTarget(port: AppPort, measure: () => boolean): PortTarget {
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
    queryResult: (id, outcome) => port.postMessage({ type: "query_result", id, outcome }),
    failed: (id, code: VaultFailure) => port.postMessage({ type: "failed", id, code }),
  };
}

const isSettledKeyView = (view: string): boolean => view === "blocked" || view === "disabled" || view === "unsupported" || view === "waiting";

interface AccumulateModuleLoad {
  readonly relay: ModuleRelay<{ type: "need_accumulate_module" }, ControlPort>;
  readonly waiters: { resolve: (bytes: ArrayBuffer) => void; reject: (error: Error) => void }[];
}

export class EngineService {
  private readonly appPorts = new Map<AppPort, AppPortState>();
  private readonly tabLocks = new Map<string, AppPort>();
  private stage: Stage = { name: "idle" };
  private readonly heldKeys = new Map<string, EngineWorkerKey>();
  private listing: readonly EngineKeyListing[] = [];
  private appOnlyAccounts: readonly AppOnlyAccountListing[] = [];
  private readonly applied = new Map<string, AppliedKey>();
  private appliedWants = "[]";
  private locked = false;
  private lockEpoch = 0;
  private keysLoading: Promise<void> | null = null;
  private loadInFlight = false;
  private readonly unreadyApps = new Set<AppPort>();
  private claimFirst = false;
  private readonly owned = new Set<string>();
  private readonly elsewhere = new Set<string>();
  private readonly notifiedElsewhere = new Set<string>();
  private readonly keyViews = new Map<string, EngineAppEvent>();
  private readonly sessionViews = new Map<string, EngineAppEvent>();
  private readonly accountViews = new Map<string, EngineAppEvent>();
  private seatsView: EngineAppEvent | null = null;
  private marketFaults = 0;
  private readonly seatMap = new Map<string, string>();
  private readonly batcher: MarketBatcher;
  private endpoints: EngineEndpoints | null = null;
  private auditOrigin: string | null = null;
  private kisBridge: KisBridgeConfig | null = null;
  private orderOrigin: EnginePlace = "web";
  private ownership: Promise<boolean> | null = null;
  private waitingOwnership: Promise<void> | null = null;
  private storePromise: Promise<WorkerStore> | null = null;
  private orderDesk: OrderDesk<PortTarget> | null = null;
  private queryDesk: QueryDesk<PortTarget> | null = null;
  private accumulate: AccumulateHook | null = null;
  private readonly controls = new Set<ControlPort>();
  private accumulateLoad: AccumulateModuleLoad | null = null;
  private readonly internalTargets = new Set<PortTarget>();
  private internalRequestId = 0;
  private vaultSubscribed = false;
  private reloadChain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ServiceDeps) {
    this.batcher = new MarketBatcher(deps, (data, timing) => this.broadcastMarket(data, timing));
  }

  faults(): number {
    return this.marketFaults;
  }

  private epochNow(): number {
    return this.deps.epochNow ? this.deps.epochNow() : this.deps.now();
  }

  private isMeasuring(): boolean {
    for (const state of this.appPorts.values()) if (state.measure) return true;
    return false;
  }

  async receiveControl(control: ControlPort, message: ControlToWorker, appPort?: AppPort): Promise<void> {
    switch (message.type) {
      case "attach_app":
        if (!appPort) return;
        return this.attachApp(
          control,
          appPort,
          message.endpoints,
          message.auditOrigin,
          message.claimFirst === true,
          message.measure === true,
          message.place,
          message.kisBridge,
          message.tabLock,
        );
      case "shell_bridge":
        return this.applyKisBridge(message.bridge);
      case "module":
        return this.load(message.bytes);
      case "module_failed":
        return this.moduleFailed(control);
      case "accumulate_module":
        return this.receiveAccumulateModule(message.bytes);
      case "accumulate_module_failed":
        return this.withdrawAccumulateControl(control);
      case "lock":
        return this.lock();
      case "bye":
        this.dropControl(control);
        if (message.tabLock) {
          const bound = this.tabLocks.get(message.tabLock);
          if (bound) this.dropApp(bound);
        }
        return;
    }
  }

  async receiveApp(port: AppPort, raw: unknown): Promise<void> {
    const state = this.appPorts.get(port);
    if (!state) return;
    const message = parseAppPortMessage(raw);
    if (!message) return;
    switch (message.type) {
      case "unknown":
        return port.postMessage({ type: "failed", id: message.id, code: "unknown_command" });
      case "command":
        return this.appCommand(port, message.command);
      case "order":
        if (!this.orderDesk) return state.target.orderResult(message.id, message.order.idempotencyKey, NOT_CONNECTED);
        return this.orderDesk.place(state.target, message.id, message.order, state.measure ? message.tClick : undefined);
      case "order_ledger_heard":
        return this.orderDesk?.heard(message.version);
      case "order_withdraw":
        return this.orderDesk?.withdraw(message.key);
      case "query":
        if (!this.queryDesk) return state.target.queryResult(message.id, NOT_CONNECTED);
        return this.queryDesk.ask(state.target, message.id, message.target, message.query);
      case "accumulate":
        return this.handleAccumulate(port, message.id, message.action, message.payload);
      case "public_ip": {
        const ip = this.deps.checkPublicIp ? await this.deps.checkPublicIp() : null;
        if (!this.appPorts.has(port)) return;
        return ip ? port.postMessage({ type: "public_ip", id: message.id, ip }) : port.postMessage({ type: "failed", id: message.id, code: "ip_check_failed" });
      }
      case "bye":
        return this.dropApp(port);
    }
  }

  reloadKeys(notify = true): Promise<void> {
    const run = this.reloadChain.then(async () => {
      if (this.locked || this.stage.name !== "running") return;
      const store = await this.openStore();
      const { workerKeys, listing, appOnlyAccounts } = await engineKeySet(store, this.kisBridge !== null);
      if (this.locked || this.stage.name !== "running") return;
      this.heldKeys.clear();
      for (const key of workerKeys) this.heldKeys.set(key.id, key);
      this.listing = listing;
      this.appOnlyAccounts = appOnlyAccounts;
      this.reconcile();
      const accountEvents = this.syncKnownAccounts();
      this.accumulate?.onKeysChanged?.(listing);
      if (notify) {
        this.broadcast({ type: "keys", keys: listing, ...(appOnlyAccounts.length > 0 ? { appOnly: appOnlyAccounts } : {}) });
        for (const event of accountEvents) this.broadcast({ type: "event", event });
      }
    });
    this.reloadChain = run.catch(() => undefined);
    return run;
  }

  private openStore(): Promise<WorkerStore> {
    if (this.storePromise) return this.storePromise;
    const opening = this.deps.openStore();
    this.storePromise = opening;
    opening.catch(() => {
      if (this.storePromise === opening) this.storePromise = null;
    });
    return opening;
  }

  private ensureAppPort(port: AppPort, measure: boolean): AppPortState {
    let state = this.appPorts.get(port);
    if (!state) {
      const target = makeTarget(port, () => this.appPorts.get(port)?.measure === true);
      state = { wants: [], wantSet: new Set(), tabLock: null, measure, cancelWatch: null, target };
      this.appPorts.set(port, state);
    } else if (measure) {
      state.measure = true;
    }
    return state;
  }

  private watchAppPort(port: AppPort, tabLock: string | undefined): void {
    if (!tabLock) return;
    const state = this.appPorts.get(port);
    if (!state || state.tabLock === tabLock) return;
    if (state.tabLock) this.tabLocks.delete(state.tabLock);
    state.cancelWatch?.();
    state.tabLock = tabLock;
    this.tabLocks.set(tabLock, port);
    if (!this.deps.watchTab) return;
    state.cancelWatch = this.deps.watchTab(tabLock, () => {
      if (this.appPorts.get(port)?.tabLock === tabLock) this.dropApp(port);
    });
  }

  private applyKisBridge(raw: KisBridgeConfig): void {
    const parsed = parseKisBridgeConfig(raw);
    if (parsed === null) return;
    const same = this.kisBridge !== null && this.kisBridge.port === parsed.port && this.kisBridge.ticket === parsed.ticket && this.kisBridge.env === parsed.env;
    this.kisBridge = parsed;
    if (this.stage.name !== "running" || same) return;
    this.stage.engine.setKisBridge?.(parsed);
    void this.reloadKeys(true);
  }

  private async attachApp(
    control: ControlPort,
    appPort: AppPort,
    endpoints: EngineEndpoints,
    auditOrigin: string,
    claimFirst: boolean,
    measure: boolean,
    place: EnginePlace | undefined,
    kisBridge: KisBridgeConfig | undefined,
    tabLock: string | undefined,
  ): Promise<void> {
    this.controls.add(control);
    this.accumulateLoad?.relay.offer(control);
    this.ensureAppPort(appPort, measure);
    this.endpoints ??= endpoints;
    this.auditOrigin ??= auditOrigin;
    if (place === "app" && this.orderOrigin !== "app") {
      this.orderOrigin = "app";
      this.orderDesk?.setOrigin("app");
      this.accumulate?.onPlaceChanged?.("app");
    }
    if (kisBridge !== undefined) this.applyKisBridge(kisBridge);
    this.watchAppPort(appPort, tabLock);
    if (claimFirst && !this.claimFirst) {
      this.claimFirst = true;
      this.reconcile();
    }
    if (this.stage.name === "idle" || (this.stage.name === "other_engine" && this.waitingOwnership === null)) {
      if (this.stage.name === "other_engine") this.ownership = null;
      this.ownership ??= this.deps.ownEngine();
      const owns = await this.ownership;
      if (this.stage.name === "idle" || this.stage.name === "other_engine") {
        if (owns) {
          this.stage = { name: "loading", relay: new ModuleRelay({ type: "need_module" }), waitingApps: new Set() };
        } else {
          this.ownership = null;
          this.stage = { name: "other_engine" };
          this.waitForOtherEngine();
        }
      }
    }
    switch (this.stage.name) {
      case "other_engine":
        return appPort.postMessage({ type: "unavailable", reason: "other_engine" });
      case "loading":
        this.locked = false;
        return this.askModule(control, appPort);
      case "running":
        this.unreadyApps.add(appPort);
        if (this.locked) void this.reopen();
        await this.settleOpening();
        if (!this.locked) this.readyUnready();
    }
  }

  private waitForOtherEngine(): void {
    if (!this.deps.waitEngineOwnership || this.waitingOwnership !== null) return;
    const wait = this.deps.waitEngineOwnership().then(
      (acquired) => {
        if (this.waitingOwnership === wait) this.waitingOwnership = null;
        if (!acquired) return;
        this.ownership = Promise.resolve(true);
        if (this.stage.name === "other_engine") this.stage = { name: "idle" };
      },
      () => {
        if (this.waitingOwnership === wait) this.waitingOwnership = null;
      },
    );
    this.waitingOwnership = wait;
  }

  private async settleOpening(): Promise<void> {
    for (let loading = this.keysLoading; loading !== null; loading = this.keysLoading) await loading;
  }

  private readyUnready(): void {
    const ports = [...this.unreadyApps];
    this.unreadyApps.clear();
    for (const port of ports) {
      if (!this.appPorts.has(port)) continue;
      port.postMessage({ type: "ready", version: ENGINE_VERSION });
      this.replay(port);
    }
  }

  private reopen(): Promise<void> {
    const epoch = this.lockEpoch;
    this.locked = false;
    return this.loadKeys(
      this.reloadKeys(true).then(async () => {
        if (this.lockEpoch !== epoch || this.locked) return;
        this.readyAccumulateAfter(this.orderDesk?.open(), epoch);
      }),
    );
  }

  private loadKeys(work: Promise<void>): Promise<void> {
    const run = work.catch(() => undefined).finally(() => {
      if (this.keysLoading === run) this.keysLoading = null;
    });
    this.keysLoading = run;
    return run;
  }

  private moduleFailed(control: ControlPort): void {
    if (this.stage.name !== "loading" || this.loadInFlight) return;
    const { relay, waitingApps } = this.stage;
    if (!relay.withdraw(control) || !relay.exhausted) return;
    this.stage = { name: "idle" };
    for (const waiter of waitingApps) {
      if (this.appPorts.has(waiter)) waiter.postMessage({ type: "unavailable", reason: "load_failed" });
    }
  }

  private dropControl(control: ControlPort): void {
    this.controls.delete(control);
    this.withdrawAccumulateControl(control);
    if (this.stage.name === "loading" && !this.loadInFlight) this.stage.relay.withdraw(control);
  }

  private requestAccumulateModule(): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      if (this.accumulateLoad) {
        this.accumulateLoad.waiters.push({ resolve, reject });
        return;
      }
      const relay = new ModuleRelay<{ type: "need_accumulate_module" }, ControlPort>({ type: "need_accumulate_module" });
      this.accumulateLoad = { relay, waiters: [{ resolve, reject }] };
      for (const control of this.controls) relay.offer(control);
      this.failExhaustedAccumulateLoad();
    });
  }

  private receiveAccumulateModule(bytes: ArrayBuffer): void {
    const waiters = this.accumulateLoad?.waiters ?? [];
    this.accumulateLoad = null;
    for (const waiter of waiters) waiter.resolve(bytes);
  }

  private withdrawAccumulateControl(control: ControlPort): void {
    if (this.accumulateLoad?.relay.withdraw(control)) this.failExhaustedAccumulateLoad();
  }

  private failExhaustedAccumulateLoad(): void {
    if (!this.accumulateLoad?.relay.exhausted) return;
    const { waiters } = this.accumulateLoad;
    this.accumulateLoad = null;
    const error = new Error("accumulate module unavailable");
    for (const waiter of waiters) waiter.reject(error);
  }

  private askModule(control: ControlPort, appPort: AppPort): void {
    if (this.stage.name !== "loading") return;
    this.stage.waitingApps.add(appPort);
    this.stage.relay.offer(control);
  }

  private async load(bytes: ArrayBuffer): Promise<void> {
    if (this.stage.name !== "loading" || this.loadInFlight || !this.endpoints || !this.auditOrigin) return;
    this.loadInFlight = true;
    const waitingApps = this.stage.waitingApps;
    const hooks: EngineStartHooks = {
      measure: () => this.isMeasuring(),
      epochNow: () => this.epochNow(),
      beforeOrderSend: (key) => this.orderDesk?.markSendStarted(key) ?? Promise.resolve(false),
      onOrderSend: (key, atMs) => this.orderDesk?.noteOrderSend(key, atMs),
      kisBridge: this.kisBridge,
    };
    const [started, opened] = await Promise.allSettled([
      this.deps.startEngine(
        bytes,
        this.endpoints,
        (event) => this.engineEvent(event),
        (batch, timing) => this.marketBatch(batch, timing),
        hooks,
      ),
      this.openStore(),
    ]);
    this.loadInFlight = false;
    if (started.status === "rejected" || opened.status === "rejected") {
      if (started.status === "fulfilled") started.value.dispose();
      this.stage = { name: "idle" };
      for (const waiter of waitingApps) {
        if (this.appPorts.has(waiter)) waiter.postMessage({ type: "unavailable", reason: "load_failed" });
      }
      return;
    }
    const engine = started.value;
    const store = opened.value;
    const lockEpoch = this.lockEpoch;
    const sendOrder = (command: EngineCommandWire) => {
      if (this.stage.name === "running" && !this.locked) this.stage.engine.command(command);
    };
    const isLive = (target: PortTarget) => {
      if (this.internalTargets.has(target)) return true;
      for (const state of this.appPorts.values()) if (state.target === target) return true;
      return false;
    };
    this.queryDesk = new QueryDesk<PortTarget>({
      engineReady: () => this.stage.name === "running" && !this.locked,
      send: sendOrder,
    });
    this.orderDesk = new OrderDesk<PortTarget>({
      now: this.deps.now,
      send: sendOrder,
      audit: this.deps.createAudit(this.auditOrigin),
      retired: store,
      broadcast: (event) => {
        this.broadcast({ type: "order_event", event });
        this.accumulate?.onOrderEvent?.(event);
      },
      isLive,
      setTimer: this.deps.setTimer,
      clearTimer: this.deps.clearTimer,
      measure: () => this.isMeasuring(),
      epochNow: () => this.epochNow(),
      origin: this.orderOrigin,
    });
    this.accumulate = this.deps.accumulate ? this.deps.accumulate(this.makeAccumulateHost(this.auditOrigin)) : null;
    this.stage = { name: "running", engine };
    for (const waiter of waitingApps) {
      if (this.appPorts.has(waiter)) this.unreadyApps.add(waiter);
    }
    if (!this.vaultSubscribed) {
      this.vaultSubscribed = true;
      this.deps.onVaultChange?.((signal) => {
        if (signal === "lock") this.lock();
        else void this.reloadKeys();
      });
    }
    if (this.locked) {
      this.queryDesk.lock();
      this.orderDesk.lock();
    } else {
      await this.loadKeys(this.reloadKeys(false));
    }
    if (this.locked || this.lockEpoch !== lockEpoch) return;
    const ledgerRead = this.orderDesk.open();
    this.readyUnready();
    this.readyAccumulateAfter(ledgerRead, lockEpoch);
  }

  private readyAccumulateAfter(ledgerRead: Promise<void> | undefined, lockEpoch: number): void {
    void Promise.resolve(ledgerRead).then(() => {
      if (!this.locked && this.lockEpoch === lockEpoch) this.accumulate?.onReady?.();
    });
  }

  private replay(port: AppPort): void {
    port.postMessage({ type: "keys", keys: this.listing, ...(this.appOnlyAccounts.length > 0 ? { appOnly: this.appOnlyAccounts } : {}) });
    for (const event of [...this.keyViews.values(), ...this.accountViews.values(), ...(this.seatsView ? [this.seatsView] : []), ...this.sessionViews.values()]) port.postMessage({ type: "event", event });
    for (const event of this.orderDesk?.replayEvents() ?? []) port.postMessage({ type: "order_event", event });
    for (const event of this.accumulate?.replay?.() ?? []) port.postMessage({ type: "accumulate_event", event });
  }

  private async appCommand(port: AppPort, command: EngineAppCommand): Promise<void> {
    if (command.type === "want_symbols") {
      const state = this.appPorts.get(port);
      if (state) {
        state.wants = command.symbols;
        state.wantSet = new Set(command.symbols);
      }
      return this.reconcile();
    }
    if (command.type === "key_owner") return this.keyOwner(command.id, command.owned);
    if (command.type === "set_key_disabled") {
      if (this.locked) return;
      const store = await this.openStore();
      await setEngineKeyDisabled(store, command.id, command.disabled);
      await this.reloadKeys();
      return;
    }
    if (this.stage.name === "running" && !this.locked) this.stage.engine.command(command);
  }

  private keyOwner(id: string, owned: boolean): void {
    if (!owned) {
      this.owned.delete(id);
      this.elsewhere.add(id);
      this.reconcile();
      this.accumulate?.onKeyOwnerChanged?.(id, false);
      return;
    }
    const wasBlocked = this.notifiedElsewhere.delete(id);
    this.elsewhere.delete(id);
    this.owned.add(id);
    this.reconcile();
    if (wasBlocked && this.stage.name === "running" && !this.locked && this.applied.has(id)) {
      this.keyViews.delete(id);
      this.stage.engine.command({ type: "retry_key", id });
    }
    this.accumulate?.onKeyOwnerChanged?.(id, true);
  }

  private lock(): void {
    this.locked = true;
    this.lockEpoch += 1;
    this.owned.clear();
    this.elsewhere.clear();
    this.notifiedElsewhere.clear();
    this.heldKeys.clear();
    this.listing = [];
    this.appOnlyAccounts = [];
    this.reconcile();
    this.batcher.clear();
    this.keyViews.clear();
    this.sessionViews.clear();
    this.accountViews.clear();
    this.seatsView = null;
    this.seatMap.clear();
    this.queryDesk?.lock();
    this.orderDesk?.lock();
    this.internalTargets.clear();
    this.accumulate?.onLocked?.();
    this.broadcast({ type: "locked" });
  }

  private dropApp(port: AppPort): void {
    const state = this.appPorts.get(port);
    if (!state) return;
    if (state.tabLock) this.tabLocks.delete(state.tabLock);
    state.cancelWatch?.();
    state.cancelWatch = null;
    if (this.stage.name === "loading") this.stage.waitingApps.delete(port);
    this.unreadyApps.delete(port);
    this.appPorts.delete(port);
    this.queryDesk?.drop(state.target);
    this.orderDesk?.drop(state.target);
    this.reconcile();
  }

  private reconcile(): void {
    const held = this.heldKeys;
    for (const id of new Set([...this.owned, ...this.elsewhere])) {
      if (held.has(id)) continue;
      this.owned.delete(id);
      this.elsewhere.delete(id);
      this.notifiedElsewhere.delete(id);
    }
    if (this.stage.name !== "running") return;
    const engine = this.stage.engine;
    for (const id of [...this.applied.keys()]) {
      if (held.has(id)) continue;
      engine.command({ type: "remove_key", id });
      this.applied.delete(id);
      this.keyViews.delete(id);
      this.accountViews.delete(id);
    }
    for (const [id, heldKey] of held) {
      const disabled = heldKey.disabled || (this.claimFirst && !this.owned.has(id));
      const credential = credentialOf(heldKey.key);
      const known = this.applied.get(id);
      if (known !== undefined && known.credential !== credential) {
        engine.command({ type: "remove_key", id });
        this.applied.delete(id);
        this.keyViews.delete(id);
        this.accountViews.delete(id);
        this.notifiedElsewhere.delete(id);
      }
      const applied = this.applied.get(id);
      if (applied === undefined) {
        engine.command({ type: "set_key_disabled", id, disabled });
        engine.command({ type: "add_key", id, key: heldKey.key });
        this.applied.set(id, { disabled, credential });
      } else if (applied.disabled !== disabled) {
        if (!disabled) this.keyViews.delete(id);
        engine.command({ type: "set_key_disabled", id, disabled });
        this.applied.set(id, { disabled, credential });
      }
      if (this.elsewhere.has(id) && !this.notifiedElsewhere.has(id)) {
        engine.command({ type: "key_in_use_elsewhere", id });
        this.notifiedElsewhere.add(id);
      }
    }
    const wants = [...new Set([...this.appPorts.values()].flatMap((state) => state.wants))];
    const encoded = JSON.stringify(wants);
    if (encoded !== this.appliedWants) {
      this.appliedWants = encoded;
      engine.command({ type: "want_symbols", symbols: wants });
    }
  }

  private marketBatch(batch: Uint8Array, timing?: BatcherTiming): void {
    const items = skimMarketBatch(batch);
    if (items === null) {
      this.marketFaults += 1;
      return;
    }
    this.batcher.push(items, timing);
  }

  private engineEvent(event: EngineEvent): void {
    if (ORDER_EVENT_TYPES.includes(event.type)) {
      const orderEvent = event as EngineOrderEvent;
      if (this.queryDesk?.onEvent(orderEvent)) return;
      this.orderDesk?.onEvent(orderEvent);
      if (orderEvent.type === "order_resolved") {
        const result = orderEvent.orderNo === null ? { result: "resolved" as const, by: orderEvent.by } : { result: "resolved" as const, orderNo: orderEvent.orderNo, by: orderEvent.by };
        this.accumulate?.onOrderEvent?.({ type: "order_closed", key: orderEvent.key, result });
      }
      return;
    }
    if (!APP_EVENT_TYPES.includes(event.type)) return;
    const appEvent = event as EngineAppEvent;
    if (appEvent.type === "key") {
      this.keyViews.set(appEvent.key, appEvent);
      if (isSettledKeyView(appEvent.view.type)) {
        this.accumulate?.onKeysChanged?.(this.listing);
      }
    } else if (appEvent.type === "key_account") {
      this.accountViews.set(appEvent.key, appEvent);
      this.accumulate?.onKeysChanged?.(this.listing);
    } else if (appEvent.type === "session") this.sessionViews.set(appEvent.key, appEvent);
    else this.seatsView = this.accumulateSeats(appEvent);
    this.broadcast({ type: "event", event: appEvent });
  }

  private syncKnownAccounts(): EngineAppEvent[] {
    for (const id of [...this.accountViews.keys()]) {
      if (!this.heldKeys.has(id)) this.accountViews.delete(id);
    }
    const added: EngineAppEvent[] = [];
    for (const [id, heldKey] of this.heldKeys) {
      const accountNo = heldKey.key.accountNo;
      if (!accountNo || !isBrokerAccount(accountNo)) continue;
      const existing = this.accountViews.get(id);
      if (existing?.type === "key_account" && existing.account === accountNo) continue;
      const event: EngineAppEvent = { type: "key_account", key: id, account: accountNo };
      this.accountViews.set(id, event);
      added.push(event);
    }
    return added;
  }

  private async handleAccumulate(port: AppPort, id: number, action: string, payload: unknown): Promise<void> {
    const handler = this.accumulate?.onMessage;
    if (!handler) {
      if (this.appPorts.has(port)) port.postMessage({ type: "failed", id, code: "unsupported" });
      return;
    }
    try {
      const result = await handler(action, payload);
      if (this.appPorts.has(port)) port.postMessage({ type: "accumulate_result", id, payload: result });
    } catch {
      if (this.appPorts.has(port)) port.postMessage({ type: "failed", id, code: "rejected" });
    }
  }

  private makeAccumulateHost(auditOrigin: string): AccumulateHost {
    return {
      auditOrigin,
      place: () => this.orderOrigin,
      now: this.deps.now,
      setTimer: this.deps.setTimer,
      clearTimer: this.deps.clearTimer,
      keys: () => this.listing,
      accountOf: (keyId) => {
        const view = this.accountViews.get(keyId);
        return view?.type === "key_account" ? view.account : null;
      },
      isKeyOwned: (keyId) => this.owned.has(keyId),
      isKeyOwnershipPending: (keyId) => this.claimFirst && !this.owned.has(keyId) && !this.elsewhere.has(keyId),
      isKeyAccountPending: (keyId) => this.isKeyAccountPending(keyId),
      query: (target, query) => this.internalQuery(target, query),
      placeOrder: (order) => this.internalOrder(order),
      broadcast: (event) => this.broadcast({ type: "accumulate_event", event }),
      loadWasm: () => this.requestAccumulateModule(),
      loadState: async () => {
        const store = await this.openStore();
        return store.accumulateState ? store.accumulateState() : null;
      },
      saveState: async (state) => {
        const store = await this.openStore();
        if (store.saveAccumulateState) await store.saveAccumulateState(state);
      },
    };
  }

  private isKeyAccountPending(keyId: string): boolean {
    if (this.locked || this.stage.name !== "running") return false;
    const held = this.heldKeys.get(keyId);
    if (!held || held.disabled || held.key.broker !== "kiwoom") return false;
    if (this.accountViews.get(keyId)?.type === "key_account") return false;
    if (this.elsewhere.has(keyId)) return false;
    const keyView = this.keyViews.get(keyId);
    if (keyView?.type === "key" && isSettledKeyView(keyView.view.type)) return false;
    return true;
  }

  private internalQuery(target: EngineAccountTarget, query: EngineAccountQuery): Promise<GatewayOutcome> {
    if (!this.queryDesk || this.locked || this.stage.name !== "running") return Promise.resolve(NOT_CONNECTED);
    const desk = this.queryDesk;
    const id = ++this.internalRequestId;
    return new Promise((resolve) => {
      const internal: PortTarget = {
        orderResult: () => undefined,
        queryResult: (_id, outcome) => {
          this.internalTargets.delete(internal);
          resolve(outcome);
        },
        failed: () => undefined,
      };
      this.internalTargets.add(internal);
      desk.ask(internal, id, target, query);
    });
  }

  private internalOrder(order: SignedOrder): Promise<AccumulateOrderOutcome> {
    if (!this.orderDesk || this.locked || this.stage.name !== "running") return Promise.resolve({ key: order.idempotencyKey, outcome: NOT_CONNECTED });
    const desk = this.orderDesk;
    const id = ++this.internalRequestId;
    return new Promise((resolve) => {
      const internal: PortTarget = {
        orderResult: (_id, key, outcome, text) => {
          this.internalTargets.delete(internal);
          resolve(text === undefined ? { key, outcome } : { key, outcome, text });
        },
        queryResult: () => undefined,
        failed: () => {
          this.internalTargets.delete(internal);
          resolve({ key: order.idempotencyKey, outcome: NOT_CONNECTED });
        },
      };
      this.internalTargets.add(internal);
      void desk.place(internal, id, order);
    });
  }

  private accumulateSeats(event: Extract<EngineAppEvent, { type: "seats" }>): EngineAppEvent {
    for (const [symbol] of event.release) this.seatMap.delete(symbol);
    for (const [symbol, key] of event.subscribe) this.seatMap.set(symbol, key);
    return { type: "seats", subscribe: [...this.seatMap], release: [], overflow: event.overflow, pool: event.pool };
  }

  private broadcastMarket(data: readonly MarketItemRef[], timing?: BatcherTiming): void {
    if (this.appPorts.size === 0 || data.length === 0) return;
    const MAX_WIRE_ITEMS = 0xffff;
    if (data.length > MAX_WIRE_ITEMS) {
      for (let at = 0; at < data.length; at += MAX_WIRE_ITEMS) {
        this.broadcastMarketChunk(data.slice(at, at + MAX_WIRE_ITEMS), timing);
      }
      return;
    }
    this.broadcastMarketChunk(data, timing);
  }

  private broadcastMarketChunk(data: readonly MarketItemRef[], timing?: BatcherTiming): void {
    if (data.length === 1) {
      const symbol = data[0]!.symbol;
      const ports: { readonly port: AppPort; readonly measure: boolean }[] = [];
      for (const [port, state] of this.appPorts) {
        if (state.wantSet.has(symbol)) ports.push({ port, measure: state.measure });
      }
      if (ports.length > 0) this.sendMarketGroup(data, ports, timing);
      return;
    }
    const groups = new Map<string, { readonly items: readonly MarketItemRef[]; readonly ports: { readonly port: AppPort; readonly measure: boolean }[] }>();
    for (const [port, state] of this.appPorts) {
      if (state.wantSet.size === 0) continue;
      const matched: MarketItemRef[] = [];
      let key = "";
      for (let i = 0; i < data.length; i += 1) {
        const item = data[i]!;
        if (!state.wantSet.has(item.symbol)) continue;
        matched.push(item);
        key = key === "" ? String(i) : `${key},${i}`;
      }
      if (matched.length === 0) continue;
      const allMatched = matched.length === data.length;
      const groupKey = allMatched ? "*" : key;
      let group = groups.get(groupKey);
      if (!group) {
        group = { items: allMatched ? data : matched, ports: [] };
        groups.set(groupKey, group);
      }
      group.ports.push({ port, measure: state.measure });
    }
    for (const group of groups.values()) this.sendMarketGroup(group.items, group.ports, timing);
  }

  private sendMarketGroup(items: readonly MarketItemRef[], ports: readonly { readonly port: AppPort; readonly measure: boolean }[], timing?: BatcherTiming): void {
    const encoded = joinMarketItems(items);
    const t3 = timing !== undefined && ports.some((entry) => entry.measure) ? this.epochNow() : undefined;
    for (let i = 0; i < ports.length; i += 1) {
      const { port, measure } = ports[i]!;
      const buffer = i < ports.length - 1 ? encoded.slice(0) : encoded;
      if (measure && timing !== undefined && t3 !== undefined) {
        port.postMessage({ type: "market_bin", buffer, timing: { t1: timing.t1, t2: timing.t2, t3 } }, [buffer]);
      } else {
        port.postMessage({ type: "market_bin", buffer }, [buffer]);
      }
    }
  }

  private broadcast(message: WorkerToApp): void {
    for (const port of this.appPorts.keys()) port.postMessage(message);
  }
}
