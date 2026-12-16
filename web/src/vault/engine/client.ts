import type { VaultAccountId } from "../config";
import type { EnginePlace, EngineUnavailableReason } from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import type { KisBridgeConfig } from "./kisBridge";
import type { ControlToWorker, WorkerToControl } from "./portProtocol";

export interface ClientControlPort {
  postMessage(message: ControlToWorker, transfer?: Transferable[]): void;
  onmessage: ((event: { readonly data: WorkerToControl }) => void) | null;
  start(): void;
}

export interface TabLockHandle {
  readonly name: string;
  release(): void;
}

export interface PortPair {
  readonly appPort: MessagePort;
  readonly workerPort: MessagePort;
}

export interface EngineClientDeps {
  readonly openPort: (() => ClientControlPort) | null;
  readonly createChannel: () => PortPair;
  readonly loadModule: () => Promise<ArrayBuffer>;
  readonly loadAccumulateModule?: () => Promise<ArrayBuffer>;
  readonly endpoints: EngineEndpoints;
  readonly auditOrigin: string;
  readonly holdTabLock?: () => Promise<TabLockHandle>;
}

export interface EngineClientSink {
  handOff(port: MessagePort): void;
  unavailable(reason: EngineUnavailableReason): void;
}

export class EngineClient {
  private control: ClientControlPort | null = null;
  private tabLockPromise: Promise<TabLockHandle> | null = null;
  private tabLock: TabLockHandle | null = null;
  private generation = 0;

  constructor(
    private readonly deps: EngineClientDeps,
    private readonly sink: EngineClientSink,
  ) {}

  hello(account: VaultAccountId, claimFirst = false, measure = false, place?: EnginePlace, kisBridge?: KisBridgeConfig | null): void {
    if (!this.deps.openPort) return this.sink.unavailable("no_shared_worker");
    if (!this.control) {
      const port = this.deps.openPort();
      port.onmessage = (event) => this.fromWorker(event.data);
      port.start();
      this.control = port;
    }
    const attach = (tabLock?: string) => {
      if (!this.control) return;
      const { appPort, workerPort } = this.deps.createChannel();
      this.control.postMessage(
        {
          type: "attach_app",
          account,
          endpoints: this.deps.endpoints,
          auditOrigin: this.deps.auditOrigin,
          ...(claimFirst ? { claimFirst } : {}),
          ...(measure ? { measure } : {}),
          ...(place === "app" ? { place } : {}),
          ...(kisBridge ? { kisBridge } : {}),
          ...(tabLock ? { tabLock } : {}),
        },
        [workerPort],
      );
      this.sink.handOff(appPort);
    };
    if (!this.deps.holdTabLock) return attach();
    if (this.tabLock) return attach(this.tabLock.name);
    const generation = this.generation;
    this.tabLockPromise ??= this.deps.holdTabLock();
    void this.tabLockPromise.then((handle) => {
      if (this.generation !== generation) return handle.release();
      this.tabLock = handle;
      attach(handle.name);
    });
  }

  setBridge(bridge: KisBridgeConfig): void {
    this.control?.postMessage({ type: "shell_bridge", bridge });
  }

  lock(): void {
    this.control?.postMessage({ type: "lock" });
  }

  bye(): void {
    this.generation += 1;
    const tabLock = this.tabLock?.name;
    this.control?.postMessage(tabLock ? { type: "bye", tabLock } : { type: "bye" });
    this.tabLock?.release();
    this.tabLock = null;
    this.tabLockPromise = null;
  }

  private fromWorker(message: WorkerToControl): void {
    if (message.type === "need_module") {
      void this.deps.loadModule().then(
        (bytes) => this.control?.postMessage({ type: "module", bytes }, [bytes]),
        () => {
          this.control?.postMessage({ type: "module_failed" });
          this.sink.unavailable("load_failed");
        },
      );
      return;
    }
    if (message.type === "need_accumulate_module") {
      if (!this.deps.loadAccumulateModule) {
        this.control?.postMessage({ type: "accumulate_module_failed" });
        return;
      }
      void this.deps.loadAccumulateModule().then(
        (bytes) => this.control?.postMessage({ type: "accumulate_module", bytes }, [bytes]),
        () => {
          this.control?.postMessage({ type: "accumulate_module_failed" });
        },
      );
    }
  }
}
