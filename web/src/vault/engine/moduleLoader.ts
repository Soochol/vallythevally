import { ENGINE_VERSION } from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import { ModuleRelay } from "./moduleRelay";
import type { AppPort, AppPortState, ControlPort, EngineStartHooks, RunningEngine, ServiceDeps, Stage, WorkerStore } from "./serviceTypes";
import type { EngineCommandWire } from "./types";

export interface LoaderHooks {
  readonly openStore: () => Promise<WorkerStore>;
  readonly makeStartHooks: () => EngineStartHooks;
  readonly onEngineEvent: Parameters<ServiceDeps["startEngine"]>[2];
  readonly onMarketBatch: Parameters<ServiceDeps["startEngine"]>[3];
  readonly onControlDropped: (control: ControlPort) => void;
  readonly isLocked: () => boolean;
  readonly unlockForLoad: () => void;
  readonly onReopen: () => Promise<void>;
  readonly onStarted: (engine: RunningEngine, store: WorkerStore) => void;
  readonly afterRunning: () => Promise<void>;
  readonly replay: (port: AppPort) => void;
}

export class EngineModuleLoader {
  private stage: Stage = { name: "idle" };
  private loadInFlight = false;
  private keysLoading: Promise<void> | null = null;
  private readonly unreadyApps = new Set<AppPort>();
  private ownership: Promise<boolean> | null = null;
  private waitingOwnership: Promise<void> | null = null;
  readonly controls = new Set<ControlPort>();

  constructor(
    private readonly deps: ServiceDeps,
    private readonly appPorts: ReadonlyMap<AppPort, AppPortState>,
    private readonly hooks: LoaderHooks,
  ) {}

  running(): RunningEngine | null {
    return this.stage.name === "running" ? this.stage.engine : null;
  }

  isRunning(): boolean {
    return this.stage.name === "running";
  }

  sendCommand(command: EngineCommandWire): void {
    if (this.stage.name === "running" && !this.hooks.isLocked()) this.stage.engine.command(command);
  }

  dropApp(port: AppPort): void {
    if (this.stage.name === "loading") this.stage.waitingApps.delete(port);
    this.unreadyApps.delete(port);
  }

  dropControl(control: ControlPort): void {
    this.controls.delete(control);
    this.hooks.onControlDropped(control);
    if (this.stage.name === "loading" && !this.loadInFlight) this.stage.relay.withdraw(control);
  }

  moduleFailed(control: ControlPort): void {
    if (this.stage.name !== "loading" || this.loadInFlight) return;
    const { relay, waitingApps } = this.stage;
    if (!relay.withdraw(control) || !relay.exhausted) return;
    this.stage = { name: "idle" };
    for (const waiter of waitingApps) {
      if (this.appPorts.has(waiter)) waiter.postMessage({ type: "unavailable", reason: "load_failed" });
    }
  }

  loadKeys(work: Promise<void>): Promise<void> {
    const run = work.catch(() => undefined).finally(() => {
      if (this.keysLoading === run) this.keysLoading = null;
    });
    this.keysLoading = run;
    return run;
  }

  readyUnready(): void {
    const ports = [...this.unreadyApps];
    this.unreadyApps.clear();
    for (const port of ports) {
      if (!this.appPorts.has(port)) continue;
      port.postMessage({ type: "ready", version: ENGINE_VERSION });
      this.hooks.replay(port);
    }
  }

  async attach(control: ControlPort, appPort: AppPort): Promise<void> {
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
        this.hooks.unlockForLoad();
        return this.askModule(control, appPort);
      case "running":
        this.unreadyApps.add(appPort);
        if (this.hooks.isLocked()) void this.hooks.onReopen();
        await this.settleOpening();
        if (!this.hooks.isLocked()) this.readyUnready();
    }
  }

  async load(bytes: ArrayBuffer, endpoints: EngineEndpoints | null, auditOrigin: string | null): Promise<void> {
    if (this.stage.name !== "loading" || this.loadInFlight || !endpoints || !auditOrigin) return;
    this.loadInFlight = true;
    const waitingApps = this.stage.waitingApps;
    const [started, opened] = await Promise.allSettled([
      this.deps.startEngine(
        bytes,
        endpoints,
        this.hooks.onEngineEvent,
        this.hooks.onMarketBatch,
        this.hooks.makeStartHooks(),
      ),
      this.hooks.openStore(),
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
    this.hooks.onStarted(engine, store);
    this.stage = { name: "running", engine };
    for (const waiter of waitingApps) {
      if (this.appPorts.has(waiter)) this.unreadyApps.add(waiter);
    }
    await this.hooks.afterRunning();
  }

  private askModule(control: ControlPort, appPort: AppPort): void {
    if (this.stage.name !== "loading") return;
    this.stage.waitingApps.add(appPort);
    this.stage.relay.offer(control);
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
}
