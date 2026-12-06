import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import type { SignedOrderSwitch } from "../../api/generated/contract/SignedOrderSwitch";
import type { EngineAppCommand, EngineKeyListing, EngineUnavailableReason, VaultFailure } from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import type { PageToWorker, WorkerToPage } from "./portProtocol";
import type { EngineAccountQuery, EngineAccountTarget, EngineAppEvent, EngineMarketData, EngineOrderEvent } from "./types";

export interface ClientPort {
  postMessage(message: PageToWorker, transfer?: Transferable[]): void;
  onmessage: ((event: { readonly data: WorkerToPage }) => void) | null;
  start(): void;
}

export interface TabLockHandle {
  readonly name: string;
  release(): void;
}

export interface EngineClientDeps {
  readonly openPort: (() => ClientPort) | null;
  readonly loadModule: () => Promise<ArrayBuffer>;
  readonly endpoints: EngineEndpoints;
  readonly auditOrigin: string;
  readonly holdTabLock?: () => Promise<TabLockHandle>;
}

export interface EngineClientSink {
  ready(): void;
  locked?(): void;
  unavailable(reason: EngineUnavailableReason): void;
  keys(keys: readonly EngineKeyListing[]): void;
  event(event: EngineAppEvent): void;
  market(data: readonly EngineMarketData[]): void;
  orderEvent(event: EngineOrderEvent): void;
  orderResult(id: number, key: string, outcome: GatewayOutcome, text?: string): void;
  queryResult(id: number, outcome: GatewayOutcome): void;
  done(id: number): void;
  failed(id: number, code: VaultFailure): void;
}

export class EngineClient {
  private port: ClientPort | null = null;
  private armed = false;
  private tabLockPromise: Promise<TabLockHandle> | null = null;
  private tabLock: TabLockHandle | null = null;

  constructor(
    private readonly deps: EngineClientDeps,
    private readonly sink: EngineClientSink,
  ) {}

  get isArmed(): boolean {
    return this.armed;
  }

  hello(claimFirst = false): void {
    if (!this.deps.openPort) return this.sink.unavailable("no_shared_worker");
    this.armed = true;
    if (!this.port) {
      const port = this.deps.openPort();
      port.onmessage = (event) => this.fromWorker(event.data);
      port.start();
      this.port = port;
    }
    const postHello = (tabLock?: string) => {
      if (!this.armed || !this.port) return;
      this.port.postMessage({
        type: "hello",
        endpoints: this.deps.endpoints,
        auditOrigin: this.deps.auditOrigin,
        ...(claimFirst ? { claimFirst } : {}),
        ...(tabLock ? { tabLock } : {}),
      });
    };
    if (!this.deps.holdTabLock) return postHello();
    if (this.tabLock) return postHello(this.tabLock.name);
    this.tabLockPromise ??= this.deps.holdTabLock().then((handle) => {
      this.tabLock = handle;
      return handle;
    });
    void this.tabLockPromise.then((handle) => postHello(handle.name));
  }

  command(command: EngineAppCommand): void {
    this.port?.postMessage({ type: "command", command });
  }

  order(id: number, order: SignedOrder): void {
    this.port?.postMessage({ type: "order", id, order });
  }

  orderSwitch(id: number, signed: SignedOrderSwitch): void {
    this.port?.postMessage({ type: "order_switch", id, signed });
  }

  orderResolve(id: number, resolution: SignedOrderResolution): void {
    this.port?.postMessage({ type: "order_resolve", id, resolution });
  }

  query(id: number, target: EngineAccountTarget, query: EngineAccountQuery): void {
    this.port?.postMessage({ type: "query", id, target, query });
  }

  lock(): void {
    this.armed = false;
    this.port?.postMessage({ type: "lock" });
  }

  bye(): void {
    this.armed = false;
    this.port?.postMessage({ type: "bye" });
    this.tabLock?.release();
    this.tabLock = null;
    this.tabLockPromise = null;
  }

  private fromWorker(message: WorkerToPage): void {
    switch (message.type) {
      case "need_module":
        void this.deps.loadModule().then(
          (bytes) => this.port?.postMessage({ type: "module", bytes }, [bytes]),
          () => this.sink.unavailable("load_failed"),
        );
        return;
      case "ready":
        return this.sink.ready();
      case "locked":
        this.armed = false;
        this.sink.locked?.();
        return;
      case "unavailable":
        return this.sink.unavailable(message.reason);
      case "keys":
        return this.sink.keys(message.keys);
      case "event":
        return this.sink.event(message.event);
      case "market":
        return this.sink.market(message.data);
      case "order_event":
        return this.sink.orderEvent(message.event);
      case "order_result":
        return this.sink.orderResult(message.id, message.key, message.outcome, message.text);
      case "query_result":
        return this.sink.queryResult(message.id, message.outcome);
      case "done":
        return this.sink.done(message.id);
      case "failed":
        return this.sink.failed(message.id, message.code);
    }
  }
}
