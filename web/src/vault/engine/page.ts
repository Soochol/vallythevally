import wasmUrl from "../../wasm/engine/engine_bg.wasm?url";
import { overrideEndpoints } from "./endpoints";
import { EngineClient, type ClientPort, type EngineClientSink } from "./client";

const ENGINE_WORKER_NAME = "tikk-engine";

function openSharedWorker(): ClientPort {
  return new SharedWorker(new URL("./worker.ts", import.meta.url), { type: "module", name: ENGINE_WORKER_NAME }).port as unknown as ClientPort;
}

async function loadModule(): Promise<ArrayBuffer> {
  const response = await fetch(wasmUrl, { credentials: "omit" });
  if (!response.ok) throw new Error("engine module");
  return response.arrayBuffer();
}

export function startPageEngine(restUrl: string | undefined, wsUrl: string | undefined, sink: EngineClientSink): EngineClient {
  return new EngineClient({ openPort: typeof SharedWorker === "function" ? openSharedWorker : null, loadModule, endpoints: overrideEndpoints(restUrl, wsUrl) }, sink);
}
