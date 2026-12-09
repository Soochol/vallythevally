import accumulateWasmUrl from "../../wasm/accumulate/accumulate_bg.wasm?url";
import wasmUrl from "../../wasm/engine/engine_bg.wasm?url";
import engineWorkerUrl from "./worker.ts?sharedworker&url";
import { overrideEndpoints } from "./endpoints";
import { EngineClient, type ClientControlPort, type EngineClientSink, type TabLockHandle } from "./client";

const ENGINE_WORKER_NAME = "tikk-engine";
const APP_VAULT_PREFIX = "/app/";

export function workerScriptUrl(baseUrl: URL, pathname: string = typeof location === "undefined" ? "" : location.pathname): URL {
  if (!pathname.startsWith(APP_VAULT_PREFIX) || baseUrl.pathname.startsWith(APP_VAULT_PREFIX)) return baseUrl;
  const appUrl = new URL(baseUrl.href);
  appUrl.pathname = `/app${baseUrl.pathname.startsWith("/") ? baseUrl.pathname : `/${baseUrl.pathname}`}`;
  return appUrl;
}

function openSharedWorker(): ClientControlPort {
  const scriptUrl = workerScriptUrl(new URL(engineWorkerUrl, location.origin));
  return new SharedWorker(scriptUrl, { name: ENGINE_WORKER_NAME }).port as unknown as ClientControlPort;
}

async function loadModule(): Promise<ArrayBuffer> {
  const response = await fetch(wasmUrl, { credentials: "omit" });
  if (!response.ok) throw new Error("engine module");
  return response.arrayBuffer();
}

async function loadAccumulateModule(): Promise<ArrayBuffer> {
  const response = await fetch(accumulateWasmUrl, { credentials: "omit" });
  if (!response.ok) throw new Error("accumulate module");
  return response.arrayBuffer();
}

function holdTabLock(): Promise<TabLockHandle> {
  const name = `tikk-engine-tab:${crypto.randomUUID()}`;
  return new Promise((resolve) => {
    let release: () => void = () => undefined;
    void navigator.locks.request(name, { mode: "exclusive" }, () => {
      const held = new Promise<void>((done) => {
        release = done;
      });
      resolve({ name, release });
      return held;
    });
  });
}

export function startPageEngine(restUrl: string | undefined, wsUrl: string | undefined, auditOrigin: string, sink: EngineClientSink): EngineClient {
  return new EngineClient(
    {
      openPort: typeof SharedWorker === "function" ? openSharedWorker : null,
      createChannel: () => {
        const channel = new MessageChannel();
        return { appPort: channel.port1, workerPort: channel.port2 };
      },
      loadModule,
      loadAccumulateModule,
      endpoints: overrideEndpoints(restUrl, wsUrl),
      auditOrigin,
      holdTabLock: typeof navigator !== "undefined" && navigator.locks ? holdTabLock : undefined,
    },
    sink,
  );
}
