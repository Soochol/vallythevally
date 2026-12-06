import wasmUrl from "../../wasm/engine/engine_bg.wasm?url";
import { overrideEndpoints } from "./endpoints";
import { EngineClient, type ClientPort, type EngineClientSink, type TabLockHandle } from "./client";

const ENGINE_WORKER_NAME = "tikk-engine";

function openSharedWorker(): ClientPort {
  return new SharedWorker(new URL("./worker.ts", import.meta.url), { type: "module", name: ENGINE_WORKER_NAME }).port as unknown as ClientPort;
}

async function loadModule(): Promise<ArrayBuffer> {
  const response = await fetch(wasmUrl, { credentials: "omit" });
  if (!response.ok) throw new Error("engine module");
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
      loadModule,
      endpoints: overrideEndpoints(restUrl, wsUrl),
      auditOrigin,
      holdTabLock: typeof navigator !== "undefined" && navigator.locks ? holdTabLock : undefined,
    },
    sink,
  );
}
