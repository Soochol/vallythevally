import { MarketBatcher, type BatcherDeps } from "./batcher";
import type { EngineEndpoints } from "./endpoints";
import { APP_EVENT_TYPES, type PageToWorker, type WorkerKey, type WorkerToPage } from "./portProtocol";
import { ORDER_EVENT_TYPES, type EngineAppEvent, type EngineCommandWire, type EngineEvent, type EngineMarketData, type EngineOrderEvent } from "./types";

export interface ServicePort {
  postMessage(message: WorkerToPage): void;
}

export interface RunningEngine {
  command(command: EngineCommandWire): void;
  dispose(): void;
}

export interface ServiceDeps extends BatcherDeps {
  readonly ownEngine: () => Promise<boolean>;
  readonly startEngine: (bytes: ArrayBuffer, endpoints: EngineEndpoints, onEvent: (event: EngineEvent) => void) => Promise<RunningEngine>;
}

interface PortState {
  keys: Map<string, WorkerKey>;
  wants: readonly string[];
}

type Stage = { readonly name: "idle" } | { readonly name: "other_engine" } | { readonly name: "loading"; readonly waiting: Set<ServicePort> } | { readonly name: "running"; readonly engine: RunningEngine };

export class EngineService {
  private readonly ports = new Map<ServicePort, PortState>();
  private stage: Stage = { name: "idle" };
  private readonly applied = new Map<string, boolean>();
  private readonly disabledNow = new Map<string, boolean>();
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

  constructor(private readonly deps: ServiceDeps) {
    this.batcher = new MarketBatcher(deps, (data) => this.broadcast({ type: "market", data }));
  }

  connect(port: ServicePort): void {
    if (!this.ports.has(port)) this.ports.set(port, { keys: new Map(), wants: [] });
  }

  async receive(port: ServicePort, message: PageToWorker): Promise<void> {
    this.connect(port);
    switch (message.type) {
      case "hello":
        return this.hello(port, message.endpoints, message.claimFirst === true);
      case "module":
        return this.load(message.bytes, port);
      case "keys":
        return this.setKeys(port, message.keys);
      case "command":
        return this.appCommand(port, message.command);
      case "order":
        if (this.stage.name === "running" && !this.locked) this.stage.engine.command(message.command);
        return;
      case "lock":
        return this.lock();
      case "bye":
        return this.drop(port);
    }
  }

  private endpoints: EngineEndpoints | null = null;
  private ownership: Promise<boolean> | null = null;

  private async hello(port: ServicePort, endpoints: EngineEndpoints, claimFirst: boolean): Promise<void> {
    this.endpoints ??= endpoints;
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
    if (this.stage.name !== "loading" || !this.endpoints) return;
    const waiting = this.stage.waiting;
    waiting.add(port);
    try {
      const engine = await this.deps.startEngine(bytes, this.endpoints, (event) => this.engineEvent(event));
      this.stage = { name: "running", engine };
    } catch {
      this.stage = { name: "idle" };
      for (const waiter of waiting) waiter.postMessage({ type: "unavailable", reason: "load_failed" });
      return;
    }
    for (const waiter of waiting) {
      waiter.postMessage({ type: "ready" });
      this.replay(waiter);
    }
    this.reconcile();
  }

  private replay(port: ServicePort): void {
    for (const event of [...this.keyViews.values(), ...this.accountViews.values(), ...(this.seatsView ? [this.seatsView] : []), ...this.sessionViews.values()]) port.postMessage({ type: "event", event });
    for (const key of this.manualKeys) port.postMessage({ type: "order_event", event: { type: "order_manual", key } });
  }

  private setKeys(port: ServicePort, keys: readonly WorkerKey[]): void {
    if (this.locked) return;
    const state = this.ports.get(port);
    if (!state) return;
    state.keys = new Map(keys.map((key) => [key.id, key]));
    for (const key of keys) this.disabledNow.set(key.id, key.disabled);
    this.reconcile();
  }

  private appCommand(port: ServicePort, command: Extract<PageToWorker, { type: "command" }>["command"]): void {
    if (command.type === "want_symbols") {
      const state = this.ports.get(port);
      if (state) state.wants = command.symbols;
      return this.reconcile();
    }
    if (command.type === "key_owner") return this.keyOwner(command.id, command.owned);
    if (command.type !== "set_key_disabled" && this.stage.name === "running") this.stage.engine.command(command);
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
    if (wasBlocked && this.stage.name === "running" && this.applied.has(id)) this.stage.engine.command({ type: "retry_key", id });
  }

  private lock(): void {
    this.locked = true;
    this.owned.clear();
    this.elsewhere.clear();
    this.notifiedElsewhere.clear();
    for (const state of this.ports.values()) state.keys.clear();
    this.reconcile();
    this.batcher.clear();
    this.keyViews.clear();
    this.sessionViews.clear();
    this.accountViews.clear();
    this.seatsView = null;
    this.manualKeys.clear();
    this.seatMap.clear();
  }

  private drop(port: ServicePort): void {
    this.dropWaiter(port);
    this.ports.delete(port);
    this.reconcile();
  }

  private reconcile(): void {
    const held = new Map<string, WorkerKey>();
    for (const state of this.ports.values()) for (const [id, key] of state.keys) if (!held.has(id)) held.set(id, key);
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
      const disabled = (this.disabledNow.get(id) ?? heldKey.disabled) || (this.claimFirst && !this.owned.has(id));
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
      this.broadcast({ type: "order_event", event: orderEvent });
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
