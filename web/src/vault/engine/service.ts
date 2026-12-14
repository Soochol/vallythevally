import { AccumulateHostAdapter } from "./accumulateAdapter";
import { KeyRoster } from "./keyRoster";
import { MarketFanout } from "./marketFanout";
import { ENGINE_VERSION, type EngineAppCommand, type EnginePlace } from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import { engineKeySet, setEngineKeyDisabled } from "./keys";
import { parseKisBridgeConfig, type KisBridgeConfig } from "./kisBridge";
import { ModuleRelay } from "./moduleRelay";
import { OrderDesk } from "./orderDesk";
import { APP_EVENT_TYPES, parseAppPortMessage, type ControlToWorker, type WorkerToApp } from "./portProtocol";
import { QueryDesk } from "./queries";
import {
  NOT_CONNECTED,
  makeTarget,
  type AppPort,
  type AppPortState,
  type ControlPort,
  type EngineStartHooks,
  type PortTarget,
  type ServiceDeps,
  type Stage,
  type WorkerStore,
} from "./serviceTypes";
import { ORDER_EVENT_TYPES, type EngineAppEvent, type EngineCommandWire, type EngineEvent, type EngineOrderEvent } from "./types";

export type { AppPort, ControlPort, EngineStartHooks, RunningEngine, ServiceDeps, VaultSignal, WorkerStore } from "./serviceTypes";

export class EngineService {
  private readonly appPorts = new Map<AppPort, AppPortState>();
  private readonly tabLocks = new Map<string, AppPort>();
  private stage: Stage = { name: "idle" };
  private readonly roster = new KeyRoster();
  private locked = false;
  private lockEpoch = 0;
  private keysLoading: Promise<void> | null = null;
  private loadInFlight = false;
  private readonly unreadyApps = new Set<AppPort>();
  private readonly market: MarketFanout;
  private endpoints: EngineEndpoints | null = null;
  private auditOrigin: string | null = null;
  private kisBridge: KisBridgeConfig | null = null;
  private orderOrigin: EnginePlace = "web";
  private ownership: Promise<boolean> | null = null;
  private waitingOwnership: Promise<void> | null = null;
  private storePromise: Promise<WorkerStore> | null = null;
  private orderDesk: OrderDesk<PortTarget> | null = null;
  private queryDesk: QueryDesk<PortTarget> | null = null;
  private readonly controls = new Set<ControlPort>();
  private readonly accumulate: AccumulateHostAdapter;
  private vaultSubscribed = false;
  private reloadChain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ServiceDeps) {
    this.market = new MarketFanout(deps, () => this.epochNow(), this.appPorts);
    this.accumulate = new AccumulateHostAdapter({
      controls: this.controls,
      appPorts: this.appPorts,
      now: deps.now,
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
      place: () => this.orderOrigin,
      keys: () => this.roster.keys(),
      accountOf: (keyId) => this.roster.accountOf(keyId),
      isKeyOwned: (keyId) => this.roster.isKeyOwned(keyId),
      isKeyOwnershipPending: (keyId) => this.roster.isKeyOwnershipPending(keyId),
      isKeyAccountPending: (keyId) => this.roster.isKeyAccountPending(keyId, !this.locked && this.stage.name === "running"),
      canDispatch: () => !this.locked && this.stage.name === "running",
      queryDesk: () => this.queryDesk,
      orderDesk: () => this.orderDesk,
      broadcast: (event) => this.broadcast({ type: "accumulate_event", event }),
      loadState: async () => {
        const store = await this.openStore();
        return store.accumulateState ? store.accumulateState() : null;
      },
      saveState: async (state) => {
        const store = await this.openStore();
        if (store.saveAccumulateState) await store.saveAccumulateState(state);
      },
    });
  }

  faults(): number {
    return this.market.faults();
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
        return this.accumulate.receiveModule(message.bytes);
      case "accumulate_module_failed":
        return this.accumulate.withdrawControl(control);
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
        return this.accumulate.handleMessage(port, message.id, message.action, message.payload);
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
      const accountEvents = this.roster.applyKeySet(workerKeys, listing, appOnlyAccounts, this.stage.engine);
      this.market.syncWants((command) => {
        if (this.stage.name === "running") this.stage.engine.command(command);
      });
      this.accumulate.onKeysChanged(listing);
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
    this.accumulate.offerControl(control);
    this.ensureAppPort(appPort, measure);
    this.endpoints ??= endpoints;
    this.auditOrigin ??= auditOrigin;
    if (place === "app" && this.orderOrigin !== "app") {
      this.orderOrigin = "app";
      this.orderDesk?.setOrigin("app");
      this.accumulate.onPlaceChanged("app");
    }
    if (kisBridge !== undefined) this.applyKisBridge(kisBridge);
    this.watchAppPort(appPort, tabLock);
    if (claimFirst && this.roster.enableClaimFirst()) {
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
    this.accumulate.withdrawControl(control);
    if (this.stage.name === "loading" && !this.loadInFlight) this.stage.relay.withdraw(control);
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
        (batch, timing) => this.market.push(batch, timing),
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
      if (this.accumulate.hasTarget(target)) return true;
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
        this.accumulate.onOrderEvent(event);
      },
      isLive,
      setTimer: this.deps.setTimer,
      clearTimer: this.deps.clearTimer,
      measure: () => this.isMeasuring(),
      epochNow: () => this.epochNow(),
      origin: this.orderOrigin,
    });
    this.accumulate.init(this.deps.accumulate, this.auditOrigin);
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
    this.accumulate.readyAfter(ledgerRead, () => !this.locked && this.lockEpoch === lockEpoch);
  }

  private replay(port: AppPort): void {
    const appOnly = this.roster.appOnly();
    port.postMessage({ type: "keys", keys: this.roster.keys(), ...(appOnly.length > 0 ? { appOnly } : {}) });
    for (const event of this.roster.replayEvents()) port.postMessage({ type: "event", event });
    for (const event of this.orderDesk?.replayEvents() ?? []) port.postMessage({ type: "order_event", event });
    for (const event of this.accumulate.replay()) port.postMessage({ type: "accumulate_event", event });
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
    const engine = this.stage.name === "running" && !this.locked ? this.stage.engine : null;
    this.roster.keyOwner(id, owned, engine);
    if (engine) this.market.syncWants((command) => engine.command(command));
    this.accumulate.onKeyOwnerChanged(id, owned);
  }

  private lock(): void {
    this.locked = true;
    this.lockEpoch += 1;
    const engine = this.stage.name === "running" ? this.stage.engine : null;
    this.roster.clearOnLock(engine);
    if (engine) this.market.syncWants((command) => engine.command(command));
    this.market.clear();
    this.queryDesk?.lock();
    this.orderDesk?.lock();
    this.accumulate.onLocked();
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
    const engine = this.stage.name === "running" ? this.stage.engine : null;
    this.roster.reconcile(engine);
    if (engine) this.market.syncWants((command) => engine.command(command));
  }

  private engineEvent(event: EngineEvent): void {
    if (ORDER_EVENT_TYPES.includes(event.type)) {
      const orderEvent = event as EngineOrderEvent;
      if (this.queryDesk?.onEvent(orderEvent)) return;
      this.orderDesk?.onEvent(orderEvent);
      if (orderEvent.type === "order_resolved") {
        const result = orderEvent.orderNo === null ? { result: "resolved" as const, by: orderEvent.by } : { result: "resolved" as const, orderNo: orderEvent.orderNo, by: orderEvent.by };
        this.accumulate.onOrderEvent({ type: "order_closed", key: orderEvent.key, result });
      }
      return;
    }
    if (!APP_EVENT_TYPES.includes(event.type)) return;
    const appEvent = event as EngineAppEvent;
    if (this.roster.recordEvent(appEvent)) {
      this.accumulate.onKeysChanged(this.roster.keys());
    }
    this.broadcast({ type: "event", event: appEvent });
  }

  private broadcast(message: WorkerToApp): void {
    for (const port of this.appPorts.keys()) port.postMessage(message);
  }
}
