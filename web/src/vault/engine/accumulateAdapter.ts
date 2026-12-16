import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { EngineKeyListing, EnginePlace } from "../protocol";
import type { AccumulateHook, AccumulateHookFactory, AccumulateHost, AccumulateOrderOutcome } from "./accumulateHook";
import { ModuleRelay } from "./moduleRelay";
import type { OrderDesk } from "./orderDesk";
import type { QueryDesk } from "./queries";
import { NOT_CONNECTED, type AppPort, type AppPortState, type ControlPort, type PortTarget } from "./serviceTypes";
import type { DeskEvent, EngineAccountQuery, EngineAccountTarget } from "./types";

interface AccumulateModuleLoad {
  readonly relay: ModuleRelay<{ type: "need_accumulate_module" }, ControlPort>;
  readonly waiters: { resolve: (bytes: ArrayBuffer) => void; reject: (error: Error) => void }[];
}

export interface AccumulateAdapterDeps {
  readonly controls: ReadonlySet<ControlPort>;
  readonly appPorts: ReadonlyMap<AppPort, AppPortState>;
  readonly now: () => number;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (id: unknown) => void;
  readonly place: () => EnginePlace;
  readonly keys: () => readonly EngineKeyListing[];
  readonly accountOf: (keyId: string) => string | null;
  readonly isKeyOwned: (keyId: string) => boolean;
  readonly isKeyOwnershipPending: (keyId: string) => boolean;
  readonly isKeyAccountPending: (keyId: string) => boolean;
  readonly canDispatch: () => boolean;
  readonly queryDesk: () => QueryDesk<PortTarget> | null;
  readonly orderDesk: () => OrderDesk<PortTarget> | null;
  readonly broadcast: (event: unknown) => void;
  readonly loadState: AccumulateHost["loadState"];
  readonly saveState: AccumulateHost["saveState"];
}

export class AccumulateHostAdapter {
  private accumulate: AccumulateHook | null = null;
  private accumulateLoad: AccumulateModuleLoad | null = null;
  private readonly internalTargets = new Set<PortTarget>();
  private internalRequestId = 0;

  constructor(private readonly deps: AccumulateAdapterDeps) {}

  init(factory: AccumulateHookFactory | null | undefined, auditOrigin: string): void {
    this.accumulate = factory ? factory(this.makeHost(auditOrigin)) : null;
  }

  hasTarget(target: PortTarget): boolean {
    return this.internalTargets.has(target);
  }

  offerControl(control: ControlPort): void {
    this.accumulateLoad?.relay.offer(control);
  }

  receiveModule(bytes: ArrayBuffer): void {
    const waiters = this.accumulateLoad?.waiters ?? [];
    this.accumulateLoad = null;
    for (const waiter of waiters) waiter.resolve(bytes);
  }

  withdrawControl(control: ControlPort): void {
    if (this.accumulateLoad?.relay.withdraw(control)) this.failExhaustedLoad();
  }

  readyAfter(ledgerRead: Promise<void> | undefined, isOpen: () => boolean): void {
    void Promise.resolve(ledgerRead).then(() => {
      if (isOpen()) this.accumulate?.onReady?.();
    });
  }

  replay(): readonly unknown[] {
    return this.accumulate?.replay?.() ?? [];
  }

  onKeysChanged(listing: readonly EngineKeyListing[]): void {
    this.accumulate?.onKeysChanged?.(listing);
  }

  onPlaceChanged(place: EnginePlace): void {
    this.accumulate?.onPlaceChanged?.(place);
  }

  onKeyOwnerChanged(id: string, owned: boolean): void {
    this.accumulate?.onKeyOwnerChanged?.(id, owned);
  }

  onOrderEvent(event: DeskEvent): void {
    this.accumulate?.onOrderEvent?.(event);
  }

  onLocked(): void {
    this.internalTargets.clear();
    this.accumulate?.onLocked?.();
  }

  onAccountReset(): void {
    this.internalTargets.clear();
    this.accumulate?.onAccountReset?.();
  }

  async handleMessage(port: AppPort, id: number, action: string, payload: unknown): Promise<void> {
    const handler = this.accumulate?.onMessage;
    if (!handler) {
      if (this.deps.appPorts.has(port)) port.postMessage({ type: "failed", id, code: "unsupported" });
      return;
    }
    try {
      const result = await handler(action, payload);
      if (this.deps.appPorts.has(port)) port.postMessage({ type: "accumulate_result", id, payload: result });
    } catch {
      if (this.deps.appPorts.has(port)) port.postMessage({ type: "failed", id, code: "rejected" });
    }
  }

  private requestModule(): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      if (this.accumulateLoad) {
        this.accumulateLoad.waiters.push({ resolve, reject });
        return;
      }
      const relay = new ModuleRelay<{ type: "need_accumulate_module" }, ControlPort>({ type: "need_accumulate_module" });
      this.accumulateLoad = { relay, waiters: [{ resolve, reject }] };
      for (const control of this.deps.controls) relay.offer(control);
      this.failExhaustedLoad();
    });
  }

  private failExhaustedLoad(): void {
    if (!this.accumulateLoad?.relay.exhausted) return;
    const { waiters } = this.accumulateLoad;
    this.accumulateLoad = null;
    const error = new Error("accumulate module unavailable");
    for (const waiter of waiters) waiter.reject(error);
  }

  private makeHost(auditOrigin: string): AccumulateHost {
    return {
      auditOrigin,
      place: this.deps.place,
      now: this.deps.now,
      setTimer: this.deps.setTimer,
      clearTimer: this.deps.clearTimer,
      keys: this.deps.keys,
      accountOf: this.deps.accountOf,
      isKeyOwned: this.deps.isKeyOwned,
      isKeyOwnershipPending: this.deps.isKeyOwnershipPending,
      isKeyAccountPending: this.deps.isKeyAccountPending,
      query: (target, query) => this.internalQuery(target, query),
      placeOrder: (order) => this.internalOrder(order),
      broadcast: this.deps.broadcast,
      loadWasm: () => this.requestModule(),
      loadState: this.deps.loadState,
      saveState: this.deps.saveState,
    };
  }

  private internalQuery(target: EngineAccountTarget, query: EngineAccountQuery): Promise<GatewayOutcome> {
    const desk = this.deps.queryDesk();
    if (!desk || !this.deps.canDispatch()) return Promise.resolve(NOT_CONNECTED);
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
    const desk = this.deps.orderDesk();
    if (!desk || !this.deps.canDispatch()) return Promise.resolve({ key: order.idempotencyKey, outcome: NOT_CONNECTED });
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
}
