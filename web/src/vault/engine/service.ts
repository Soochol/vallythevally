import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { EngineKeyListing, VaultFailure } from "../protocol";
import { MarketBatcher, type BatcherDeps } from "./batcher";
import type { EngineEndpoints } from "./endpoints";
import { StoreOrderJournal, StoreOrderSwitch, type JournalStorage } from "./journal";
import { engineKeySet, setEngineKeyDisabled, type EngineKeySource, type EngineWorkerKey } from "./keys";
import { OrderDesk, type OrderAudit, type OrderTarget } from "./orders";
import { APP_EVENT_TYPES, type PageToWorker, type WorkerToPage } from "./portProtocol";
import { QueryDesk, type QueryTarget } from "./queries";
import { ORDER_EVENT_TYPES, type EngineAppEvent, type EngineCommandWire, type EngineEvent, type EngineMarketData, type EngineOrderEvent } from "./types";

export interface ServicePort {
  postMessage(message: WorkerToPage): void;
}

export interface RunningEngine {
  command(command: EngineCommandWire): void;
  dispose(): void;
}

export interface WorkerStore extends EngineKeySource, JournalStorage {
  saveEngineDisabledKeys(fingerprints: readonly string[]): Promise<void>;
}

export interface ServiceDeps extends BatcherDeps {
  readonly now: () => number;
  readonly ownEngine: () => Promise<boolean>;
  readonly startEngine: (bytes: ArrayBuffer, endpoints: EngineEndpoints, onEvent: (event: EngineEvent) => void) => Promise<RunningEngine>;
  readonly openStore: () => Promise<WorkerStore>;
  readonly createAudit: (auditOrigin: string) => OrderAudit;
  readonly watchTab?: (lockName: string, onGone: () => void) => () => void;
  readonly onVaultChange?: (reload: () => void) => () => void;
}

type PortTarget = OrderTarget & QueryTarget;

interface PortState {
  wants: readonly string[];
  tabLock: string | null;
  cancelWatch: (() => void) | null;
  readonly target: PortTarget;
}

type Stage =
  | { readonly name: "idle" }
  | { readonly name: "other_engine" }
  | { readonly name: "loading"; readonly waiting: Set<ServicePort> }
  | { readonly name: "running"; readonly engine: RunningEngine };

const NOT_CONNECTED: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };

function makeTarget(port: ServicePort): PortTarget {
  return {
    orderResult: (id, key, outcome, text) => port.postMessage(text === undefined ? { type: "order_result", id, key, outcome } : { type: "order_result", id, key, outcome, text }),
    queryResult: (id, outcome) => port.postMessage({ type: "query_result", id, outcome }),
    done: (id) => port.postMessage({ type: "done", id }),
    failed: (id, code: VaultFailure) => port.postMessage({ type: "failed", id, code }),
  };
}

export class EngineService {
  private readonly ports = new Map<ServicePort, PortState>();
  private stage: Stage = { name: "idle" };
  private readonly heldKeys = new Map<string, EngineWorkerKey>();
  private listing: readonly EngineKeyListing[] = [];
  private readonly applied = new Map<string, boolean>();
  private appliedWants = "[]";
  private locked = false;
  private claimFirst = false;
  private readonly owned = new Set<string>();
  private readonly elsewhere = new Set<string>();
  private readonly notifiedElsewhere = new Set<string>();
  private readonly keyViews = new Map<string, EngineAppEvent>();
  private readonly sessionViews = new Map<string, EngineAppEvent>();
  private readonly accountViews = new Map<string, EngineAppEvent>();
  private seatsView: EngineAppEvent | null = null;
  private readonly manualKeys = new Set<string>();
  private readonly seatMap = new Map<string, string>();
  private readonly batcher: MarketBatcher;
  private endpoints: EngineEndpoints | null = null;
  private auditOrigin: string | null = null;
  private ownership: Promise<boolean> | null = null;
  private storePromise: Promise<WorkerStore> | null = null;
  private orderDesk: OrderDesk<PortTarget> | null = null;
  private queryDesk: QueryDesk<PortTarget> | null = null;
  private vaultSubscribed = false;
  private reloadChain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ServiceDeps) {
    this.batcher = new MarketBatcher(deps, (data) => this.broadcast({ type: "market", data }));
  }

  connect(port: ServicePort): PortState {
    let state = this.ports.get(port);
    if (!state) {
      state = { wants: [], tabLock: null, cancelWatch: null, target: makeTarget(port) };
      this.ports.set(port, state);
    }
    return state;
  }

  async receive(port: ServicePort, message: PageToWorker): Promise<void> {
    const state = this.connect(port);
    switch (message.type) {
      case "hello":
        return this.hello(port, message.endpoints, message.auditOrigin, message.claimFirst === true, message.tabLock);
      case "module":
        return this.load(message.bytes, port);
      case "command":
        return this.appCommand(port, message.command);
      case "order":
        if (!this.orderDesk) return state.target.orderResult(message.id, message.order.idempotencyKey, NOT_CONNECTED);
        return this.orderDesk.place(state.target, message.id, message.order);
      case "order_switch":
        if (!this.orderDesk) return state.target.failed(message.id, "unsupported");
        return this.orderDesk.setSwitch(state.target, message.id, message.signed);
      case "order_resolve":
        if (!this.orderDesk) return state.target.failed(message.id, "unsupported");
        return this.orderDesk.resolve(state.target, message.id, message.resolution);
      case "query":
        if (!this.queryDesk) return state.target.queryResult(message.id, NOT_CONNECTED);
        return this.queryDesk.ask(state.target, message.id, message.target, message.query);
      case "lock":
        return this.lock();
      case "bye":
        return this.drop(port);
    }
  }

  reloadKeys(notify = true): Promise<void> {
    const run = this.reloadChain.then(async () => {
      if (this.locked || this.stage.name !== "running") return;
      const store = await this.openStore();
      const { workerKeys, listing } = await engineKeySet(store);
      if (this.locked || this.stage.name !== "running") return;
      this.heldKeys.clear();
      for (const key of workerKeys) this.heldKeys.set(key.id, key);
      this.listing = listing;
      this.reconcile();
      if (notify) this.broadcast({ type: "keys", keys: listing });
    });
    this.reloadChain = run.catch(() => undefined);
    return run;
  }

  private openStore(): Promise<WorkerStore> {
    this.storePromise ??= this.deps.openStore();
    return this.storePromise;
  }

  private watchPort(port: ServicePort, tabLock: string | undefined): void {
    if (!tabLock || !this.deps.watchTab) return;
    const state = this.ports.get(port);
    if (!state || state.tabLock === tabLock) return;
    state.cancelWatch?.();
    state.tabLock = tabLock;
    state.cancelWatch = this.deps.watchTab(tabLock, () => {
      if (this.ports.get(port)?.tabLock === tabLock) this.drop(port);
    });
  }

  private async hello(port: ServicePort, endpoints: EngineEndpoints, auditOrigin: string, claimFirst: boolean, tabLock: string | undefined): Promise<void> {
    this.endpoints ??= endpoints;
    this.auditOrigin ??= auditOrigin;
    this.watchPort(port, tabLock);
    const wasLocked = this.locked;
    this.locked = false;
    if (claimFirst && !this.claimFirst) {
      this.claimFirst = true;
      this.reconcile();
    }
    this.ownership ??= this.deps.ownEngine();
    const owns = await this.ownership;
    if (this.stage.name === "idle") this.stage = owns ? { name: "loading", waiting: new Set() } : { name: "other_engine" };
    switch (this.stage.name) {
      case "other_engine":
        return port.postMessage({ type: "unavailable", reason: "other_engine" });
      case "loading":
        return this.askModule(port);
      case "running":
        if (wasLocked) {
          this.orderDesk?.beginStarting();
          await this.reloadKeys(false);
          if (this.locked) return;
          void this.orderDesk?.start();
        }
        port.postMessage({ type: "ready" });
        return this.replay(port);
    }
  }

  private dropWaiter(port: ServicePort): void {
    if (this.stage.name !== "loading" || !this.stage.waiting.delete(port)) return;
    const next = this.stage.waiting.values().next();
    if (!next.done) next.value.postMessage({ type: "need_module" });
  }

  private askModule(port: ServicePort): void {
    if (this.stage.name !== "loading") return;
    const first = this.stage.waiting.size === 0;
    this.stage.waiting.add(port);
    if (first) port.postMessage({ type: "need_module" });
  }

  private async load(bytes: ArrayBuffer, port: ServicePort): Promise<void> {
    if (this.stage.name !== "loading" || !this.endpoints || !this.auditOrigin) return;
    const waiting = this.stage.waiting;
    waiting.add(port);
    let engine: RunningEngine;
    let store: WorkerStore;
    try {
      [engine, store] = await Promise.all([this.deps.startEngine(bytes, this.endpoints, (event) => this.engineEvent(event)), this.openStore()]);
    } catch {
      this.stage = { name: "idle" };
      for (const waiter of waiting) waiter.postMessage({ type: "unavailable", reason: "load_failed" });
      return;
    }
    const sendOrder = (command: EngineCommandWire) => {
      if (this.stage.name === "running" && !this.locked) this.stage.engine.command(command);
    };
    const isLive = (target: PortTarget) => {
      for (const state of this.ports.values()) if (state.target === target) return true;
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
      journal: new StoreOrderJournal(store, this.deps.now),
      switchStore: new StoreOrderSwitch(store),
      broadcast: (event) => this.broadcast({ type: "order_event", event }),
      isLive,
      setTimer: this.deps.setTimer,
      clearTimer: this.deps.clearTimer,
    });
    this.stage = { name: "running", engine };
    if (!this.vaultSubscribed) {
      this.vaultSubscribed = true;
      this.deps.onVaultChange?.(() => void this.reloadKeys());
    }
    this.orderDesk.beginStarting();
    await this.reloadKeys(false);
    for (const waiter of waiting) {
      if (!this.ports.has(waiter)) continue;
      waiter.postMessage({ type: "ready" });
      this.replay(waiter);
    }
    void this.orderDesk.start();
  }

  private replay(port: ServicePort): void {
    port.postMessage({ type: "keys", keys: this.listing });
    for (const event of [...this.keyViews.values(), ...this.accountViews.values(), ...(this.seatsView ? [this.seatsView] : []), ...this.sessionViews.values()]) port.postMessage({ type: "event", event });
    if (this.orderDesk?.currentSwitch !== null && this.orderDesk?.currentSwitch !== undefined) {
      port.postMessage({ type: "order_event", event: { type: "order_switch", enabled: this.orderDesk.currentSwitch } });
    }
    for (const key of this.manualKeys) port.postMessage({ type: "order_event", event: { type: "order_manual", key } });
  }

  private async appCommand(port: ServicePort, command: Extract<PageToWorker, { type: "command" }>["command"]): Promise<void> {
    if (command.type === "want_symbols") {
      const state = this.ports.get(port);
      if (state) state.wants = command.symbols;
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
      return this.reconcile();
    }
    const wasBlocked = this.notifiedElsewhere.delete(id);
    this.elsewhere.delete(id);
    this.owned.add(id);
    this.reconcile();
    if (wasBlocked && this.stage.name === "running" && !this.locked && this.applied.has(id)) this.stage.engine.command({ type: "retry_key", id });
  }

  private lock(): void {
    this.locked = true;
    this.owned.clear();
    this.elsewhere.clear();
    this.notifiedElsewhere.clear();
    this.heldKeys.clear();
    this.listing = [];
    this.reconcile();
    this.batcher.clear();
    this.keyViews.clear();
    this.sessionViews.clear();
    this.accountViews.clear();
    this.seatsView = null;
    this.manualKeys.clear();
    this.seatMap.clear();
    this.queryDesk?.lock();
    this.orderDesk?.lock();
    this.broadcast({ type: "locked" });
  }

  private drop(port: ServicePort): void {
    const state = this.ports.get(port);
    if (!state) return;
    state.cancelWatch?.();
    state.cancelWatch = null;
    this.dropWaiter(port);
    this.ports.delete(port);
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
    }
    for (const [id, heldKey] of held) {
      const disabled = heldKey.disabled || (this.claimFirst && !this.owned.has(id));
      const known = this.applied.get(id);
      if (known === undefined) {
        engine.command({ type: "set_key_disabled", id, disabled });
        engine.command({ type: "add_key", id, key: heldKey.key });
        this.applied.set(id, disabled);
      } else if (known !== disabled) {
        engine.command({ type: "set_key_disabled", id, disabled });
        this.applied.set(id, disabled);
      }
      if (this.elsewhere.has(id) && !this.notifiedElsewhere.has(id)) {
        engine.command({ type: "key_in_use_elsewhere", id });
        this.notifiedElsewhere.add(id);
      }
    }
    const wants = [...new Set([...this.ports.values()].flatMap((state) => state.wants))];
    const encoded = JSON.stringify(wants);
    if (encoded !== this.appliedWants) {
      this.appliedWants = encoded;
      engine.command({ type: "want_symbols", symbols: wants });
    }
  }

  private engineEvent(event: EngineEvent): void {
    if (event.type === "market") {
      this.batcher.push((event as { data: readonly EngineMarketData[] }).data);
      return;
    }
    if (ORDER_EVENT_TYPES.includes(event.type)) {
      const orderEvent = event as EngineOrderEvent;
      if (orderEvent.type === "order_manual") this.manualKeys.add(orderEvent.key);
      if (orderEvent.type === "order_resolved") this.manualKeys.delete(orderEvent.key);
      if (this.queryDesk?.onEvent(orderEvent)) return;
      void this.orderDesk?.onEvent(orderEvent);
      return;
    }
    if (!APP_EVENT_TYPES.includes(event.type)) return;
    const appEvent = event as EngineAppEvent;
    if (appEvent.type === "key") this.keyViews.set(appEvent.key, appEvent);
    else if (appEvent.type === "key_account") this.accountViews.set(appEvent.key, appEvent);
    else if (appEvent.type === "session") this.sessionViews.set(appEvent.key, appEvent);
    else this.seatsView = this.accumulateSeats(appEvent);
    this.broadcast({ type: "event", event: appEvent });
  }

  private accumulateSeats(event: Extract<EngineAppEvent, { type: "seats" }>): EngineAppEvent {
    for (const [symbol] of event.release) this.seatMap.delete(symbol);
    for (const [symbol, key] of event.subscribe) this.seatMap.set(symbol, key);
    return { type: "seats", subscribe: [...this.seatMap], release: [], overflow: event.overflow, pool: event.pool };
  }

  private broadcast(message: WorkerToPage): void {
    for (const port of this.ports.keys()) port.postMessage(message);
  }
}
