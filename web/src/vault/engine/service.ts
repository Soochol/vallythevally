import { AccumulateHostAdapter } from "./accumulateAdapter";
import { KeyRoster } from "./keyRoster";
import { MarketFanout } from "./marketFanout";
import { MarketQueryDesk } from "./marketQueries";
import { EngineModuleLoader } from "./moduleLoader";
import { parseVaultAccountId, type VaultAccountId } from "../config";
import { type EngineAppCommand, type EnginePlace } from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import { engineKeySet, setEngineKeyDisabled } from "./keys";
import { parseKisBridgeConfig, type KisBridgeConfig } from "./kisBridge";
import { OrderDesk } from "./orderDesk";
import { APP_EVENT_TYPES, parseAppPortMessage, type ControlToWorker, type WorkerToApp } from "./portProtocol";
import { QueryDesk } from "./queries";
import {
  MARKET_NOT_CONNECTED,
  NOT_CONNECTED,
  makeTarget,
  type AppPort,
  type AppPortState,
  type AppPortTarget,
  type ControlPort,
  type PortTarget,
  type RunningEngine,
  type ServiceDeps,
  type VaultSignal,
  type WorkerStore,
} from "./serviceTypes";
import {
  MARKET_EVENT_TYPES,
  ORDER_EVENT_TYPES,
  type EngineAppEvent,
  type EngineCommandWire,
  type EngineEvent,
  type EngineMarketEvent,
  type EngineOrderEvent,
} from "./types";

export type { AppPort, ControlPort, EngineStartHooks, RunningEngine, ServiceDeps, VaultSignal, WorkerStore } from "./serviceTypes";

export class EngineService {
  private readonly appPorts = new Map<AppPort, AppPortState>();
  private readonly tabLocks = new Map<string, AppPort>();
  private readonly roster = new KeyRoster();
  private locked = false;
  private lockEpoch = 0;
  private readonly market: MarketFanout;
  private endpoints: EngineEndpoints | null = null;
  private auditOrigin: string | null = null;
  private kisBridge: KisBridgeConfig | null = null;
  private orderOrigin: EnginePlace = "web";
  private session: { readonly account: VaultAccountId; store: Promise<WorkerStore> | null } | null = null;
  private orderDesk: OrderDesk<PortTarget> | null = null;
  private queryDesk: QueryDesk<PortTarget> | null = null;
  private marketQueryDesk: MarketQueryDesk<AppPortTarget> | null = null;
  private readonly accumulate: AccumulateHostAdapter;
  private readonly loader: EngineModuleLoader;
  private reloadChain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ServiceDeps) {
    this.market = new MarketFanout(deps, () => this.epochNow(), this.appPorts);
    this.loader = new EngineModuleLoader(deps, this.appPorts, {
      openStore: () => this.openStore(),
      makeStartHooks: () => ({
        measure: () => this.isMeasuring(),
        epochNow: () => this.epochNow(),
        beforeOrderSend: (key) => this.orderDesk?.markSendStarted(key) ?? Promise.resolve(false),
        onOrderSend: (key, atMs) => this.orderDesk?.noteOrderSend(key, atMs),
        kisBridge: this.kisBridge,
      }),
      onEngineEvent: (event) => this.engineEvent(event),
      onMarketBatch: (batch, timing) => this.market.push(batch, timing),
      onControlDropped: (control) => this.accumulate.withdrawControl(control),
      isLocked: () => this.locked,
      unlockForLoad: () => {
        this.locked = false;
      },
      onReopen: () => this.reopen(),
      onStarted: (_engine, store) => this.setupDesks(store),
      afterRunning: () => this.finishLoad(),
      replay: (port) => this.replay(port),
    });
    this.accumulate = new AccumulateHostAdapter({
      controls: this.loader.controls,
      appPorts: this.appPorts,
      now: deps.now,
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
      place: () => this.orderOrigin,
      keys: () => this.roster.keys(),
      accountOf: (keyId) => this.roster.accountOf(keyId),
      isKeyOwned: (keyId) => this.roster.isKeyOwned(keyId),
      isKeyOwnershipPending: (keyId) => this.roster.isKeyOwnershipPending(keyId),
      isKeyAccountPending: (keyId) => this.roster.isKeyAccountPending(keyId, !this.locked && this.loader.isRunning()),
      canDispatch: () => !this.locked && this.loader.isRunning(),
      queryDesk: () => this.queryDesk,
      orderDesk: () => this.orderDesk,
      broadcast: (event) => this.broadcast({ type: "accumulate_event", event }),
      loadState: async () => {
        const session = this.session;
        if (session === null) return null;
        const store = await this.openStore(session);
        if (this.session !== session) return null;
        const state = store.accumulateState ? await store.accumulateState() : null;
        return this.session === session ? state : null;
      },
      saveState: async (state) => {
        const session = this.session;
        if (session === null) return;
        const store = await this.openStore(session);
        if (this.session !== session) return;
        if (store.saveAccumulateState) await store.saveAccumulateState(state);
      },
    });
    this.deps.onVaultChange?.((signal) => this.handleVaultSignal(signal));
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
      case "attach_app": {
        if (!appPort) return;
        const account = parseVaultAccountId(message.account);
        if (account === null) return;
        return this.attachApp(
          control,
          appPort,
          account,
          message.endpoints,
          message.auditOrigin,
          message.claimFirst === true,
          message.measure === true,
          message.place,
          message.kisBridge,
          message.tabLock,
        );
      }
      case "shell_bridge":
        return this.applyKisBridge(message.bridge);
      case "module":
        return this.loader.load(message.bytes, this.endpoints, this.auditOrigin);
      case "module_failed":
        return this.loader.moduleFailed(control);
      case "accumulate_module":
        return this.accumulate.receiveModule(message.bytes);
      case "accumulate_module_failed":
        return this.accumulate.withdrawControl(control);
      case "lock":
        return this.lock();
      case "bye":
        this.loader.dropControl(control);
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
      case "market_query":
        if (!this.marketQueryDesk) return state.target.marketQueryResult(message.id, MARKET_NOT_CONNECTED);
        return this.marketQueryDesk.ask(state.target, message.id, message.query);
      case "market_query_cancel":
        return this.marketQueryDesk?.cancel(state.target, message.id);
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
      const session = this.session;
      const epoch = this.lockEpoch;
      const running = this.loader.running();
      if (this.locked || !running || session === null) return;
      const store = await this.openStore(session);
      const { workerKeys, listing, appOnlyAccounts } = await engineKeySet(store, this.kisBridge !== null);
      const current = this.loader.running();
      if (this.locked || !current || this.session !== session || this.lockEpoch !== epoch) return;
      const accountEvents = this.roster.applyKeySet(workerKeys, listing, appOnlyAccounts, current);
      this.market.syncWants((command) => {
        this.loader.running()?.command(command);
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

  private openStore(target: { readonly account: VaultAccountId; store: Promise<WorkerStore> | null } | null = this.session): Promise<WorkerStore> {
    if (target === null) return Promise.reject(new Error("no active account"));
    if (target.store !== null) return target.store;
    const opening = this.deps.openStore(target.account);
    target.store = opening;
    opening.catch(() => {
      if (target.store === opening) target.store = null;
    });
    return opening;
  }

  private ensureAppPort(port: AppPort, measure: boolean): AppPortState {
    let state = this.appPorts.get(port);
    if (!state) {
      const target = makeTarget(port, () => this.appPorts.get(port)?.measure === true);
      state = { windows: [], hidden: false, wants: [], held: [], wantSet: new Set(), tabLock: null, measure, cancelWatch: null, target };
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
    const engine = this.loader.running();
    if (!engine || same) return;
    engine.setKisBridge?.(parsed);
    void this.reloadKeys(true);
  }

  private async attachApp(
    control: ControlPort,
    appPort: AppPort,
    account: VaultAccountId,
    endpoints: EngineEndpoints,
    auditOrigin: string,
    claimFirst: boolean,
    measure: boolean,
    place: EnginePlace | undefined,
    kisBridge: KisBridgeConfig | undefined,
    tabLock: string | undefined,
  ): Promise<void> {
    if (this.session !== null && this.session.account !== account) {
      this.resetAccountSession();
    }
    if (this.session === null) {
      this.session = { account, store: null };
    }
    this.loader.controls.add(control);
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
    return this.loader.attach(control, appPort);
  }

  private reopen(): Promise<void> {
    const epoch = this.lockEpoch;
    const session = this.session;
    if (session === null) return Promise.resolve();
    this.locked = false;
    return this.loader.loadKeys(
      this.reloadKeys(true).then(async () => {
        if (this.lockEpoch !== epoch || this.locked || this.session !== session) return;
        this.readyAccumulateAfter(this.orderDesk?.open(), epoch);
      }),
    );
  }

  private setupDesks(store: WorkerStore): void {
    const sendOrder = (command: EngineCommandWire) => this.loader.sendCommand(command);
    const isLive = (target: PortTarget) => {
      if (this.accumulate.hasTarget(target)) return true;
      for (const state of this.appPorts.values()) if (state.target === target) return true;
      return false;
    };
    this.queryDesk = new QueryDesk<PortTarget>({
      engineReady: () => this.loader.isRunning() && !this.locked,
      send: sendOrder,
    });
    this.marketQueryDesk = new MarketQueryDesk<AppPortTarget>({
      engineReady: () => this.loader.isRunning() && !this.locked,
      send: sendOrder,
    });
    this.orderDesk = new OrderDesk<PortTarget>({
      now: this.deps.now,
      send: sendOrder,
      audit: this.deps.createAudit(this.auditOrigin!),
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
    this.accumulate.init(this.deps.accumulate, this.auditOrigin!);
  }

  private async finishLoad(): Promise<void> {
    const lockEpoch = this.lockEpoch;
    const session = this.session;
    if (this.locked || session === null) {
      this.queryDesk?.lock();
      this.marketQueryDesk?.lock();
      this.orderDesk?.lock();
      return;
    }
    await this.loader.loadKeys(this.reloadKeys(false));
    if (this.locked || this.lockEpoch !== lockEpoch || this.session !== session) return;
    const ledgerRead = this.orderDesk?.open();
    this.loader.readyUnready();
    this.readyAccumulateAfter(ledgerRead, lockEpoch);
  }

  private handleVaultSignal(signal: VaultSignal): void {
    switch (signal.type) {
      case "lock":
        this.lock();
        return;
      case "account":
        if (signal.account === null || (this.session !== null && this.session.account !== signal.account)) {
          this.resetAccountSession();
        }
        return;
      case "changed":
        if (this.session?.account === signal.account) {
          void this.reloadKeys();
        } else if (this.session !== null) {
          this.resetAccountSession();
        }
        return;
    }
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
        const held = command.held ?? [];
        const watched = command.symbols.slice(command.windows ?? 0);
        state.windows = command.symbols.slice(0, command.windows ?? 0);
        state.hidden = command.hidden === true;
        state.wants = state.hidden ? [] : watched;
        state.held = state.hidden ? [...watched, ...held] : held;
        state.wantSet = new Set([...command.symbols, ...held]);
      }
      return this.reconcile();
    }
    if (command.type === "key_owner") return this.keyOwner(command.id, command.owned);
    if (command.type === "set_key_disabled") {
      const session = this.session;
      if (this.locked || session === null) return;
      const store = await this.openStore(session);
      if (this.locked || this.session !== session) return;
      await setEngineKeyDisabled(store, command.id, command.disabled);
      if (this.locked || this.session !== session) return;
      await this.reloadKeys();
      return;
    }
    this.loader.sendCommand(command);
  }

  private keyOwner(id: string, owned: boolean): void {
    const engine = this.locked ? null : this.loader.running();
    this.roster.keyOwner(id, owned, engine);
    if (engine) this.market.syncWants((command) => engine.command(command));
    this.accumulate.onKeyOwnerChanged(id, owned);
  }

  private suspendEngine(): RunningEngine | null {
    this.locked = true;
    this.lockEpoch += 1;
    const engine = this.loader.running();
    this.roster.clearOnLock(engine);
    if (engine) this.market.syncWants((command) => engine.command(command));
    this.market.clear();
    this.queryDesk?.lock();
    this.marketQueryDesk?.lock();
    return engine;
  }

  private lock(): void {
    this.suspendEngine();
    this.orderDesk?.lock();
    this.accumulate.onLocked();
    this.broadcast({ type: "locked" });
  }

  private resetAccountSession(): void {
    const engine = this.suspendEngine();
    if (engine) engine.command({ type: "sync_orders", orders: [], claimed: [], announce: false });
    this.orderDesk?.resetAccount();
    this.accumulate.onAccountReset();
    this.session = null;
    this.broadcast({ type: "locked" });
    for (const port of [...this.appPorts.keys()]) {
      this.dropApp(port);
    }
  }

  private dropApp(port: AppPort): void {
    const state = this.appPorts.get(port);
    if (!state) return;
    if (state.tabLock) this.tabLocks.delete(state.tabLock);
    state.cancelWatch?.();
    state.cancelWatch = null;
    this.loader.dropApp(port);
    this.appPorts.delete(port);
    this.queryDesk?.drop(state.target);
    this.marketQueryDesk?.drop(state.target);
    this.orderDesk?.drop(state.target);
    this.reconcile();
  }

  private reconcile(): void {
    const engine = this.loader.running();
    this.roster.reconcile(engine);
    if (engine) this.market.syncWants((command) => engine.command(command));
  }

  private engineEvent(event: EngineEvent): void {
    if (MARKET_EVENT_TYPES.includes(event.type)) {
      this.marketQueryDesk?.onEvent(event as EngineMarketEvent);
      return;
    }
    if (ORDER_EVENT_TYPES.includes(event.type)) {
      const orderEvent = event as EngineOrderEvent;
      if (this.queryDesk?.onEvent(orderEvent)) return;
      const accepted = this.orderDesk?.onEvent(orderEvent) ?? false;
      if (accepted && orderEvent.type === "order_resolved") {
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
