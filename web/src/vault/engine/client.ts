import type { EngineEndpoints } from "./endpoints";
import type { PageToWorker, WorkerKey, WorkerToPage } from "./portProtocol";
import type { EngineAppCommand, EngineUnavailableReason } from "../protocol";
import type { EngineAppEvent, EngineMarketData, EngineOrderEvent, EngineOrderWire } from "./types";

export interface ClientPort {
  postMessage(message: PageToWorker, transfer?: Transferable[]): void;
  onmessage: ((event: { readonly data: WorkerToPage }) => void) | null;
  start(): void;
}

export interface EngineClientDeps {
  readonly openPort: (() => ClientPort) | null;
  readonly loadModule: () => Promise<ArrayBuffer>;
  readonly endpoints: EngineEndpoints;
}

export interface EngineClientSink {
  ready(): void;
  unavailable(reason: EngineUnavailableReason): void;
  event(event: EngineAppEvent): void;
  market(data: readonly EngineMarketData[]): void;
  orderEvent(event: EngineOrderEvent): void;
}

export class EngineClient {
  private port: ClientPort | null = null;
  private armed = false;
  private lastKeys: readonly WorkerKey[] = [];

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
    this.port.postMessage(claimFirst ? { type: "hello", endpoints: this.deps.endpoints, claimFirst } : { type: "hello", endpoints: this.deps.endpoints });
  }

  syncKeys(keys: readonly WorkerKey[]): void {
    this.lastKeys = keys;
    if (this.armed) this.port?.postMessage({ type: "keys", keys });
  }

  command(command: Exclude<EngineAppCommand, { type: "set_key_disabled" }>): void {
    this.port?.postMessage({ type: "command", command });
  }

  order(command: EngineOrderWire): void {
    this.port?.postMessage({ type: "order", command });
  }

  lock(): void {
    this.armed = false;
    this.lastKeys = [];
    this.port?.postMessage({ type: "lock" });
  }

  bye(): void {
    this.port?.postMessage({ type: "bye" });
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
        this.sink.ready();
        if (this.armed) this.port?.postMessage({ type: "keys", keys: this.lastKeys });
        return;
      case "unavailable":
        return this.sink.unavailable(message.reason);
      case "event":
        return this.sink.event(message.event);
      case "market":
        return this.sink.market(message.data);
      case "order_event":
        return this.sink.orderEvent(message.event);
    }
  }
}
