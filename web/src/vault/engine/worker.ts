import init, { EngineHandle } from "../../wasm/engine/engine.js";
import { EngineHost } from "./host";
import type { PageToWorker } from "./portProtocol";
import { EngineService, type RunningEngine } from "./service";

const ENGINE_LOCK = "tikk-engine";
const ENGINE_RETRY_MS = 5_000;

function ownEngine(): Promise<boolean> {
  return new Promise((resolve) => {
    void navigator.locks.request(ENGINE_LOCK, { mode: "exclusive", ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      return lock === null ? undefined : new Promise<never>(() => undefined);
    });
  });
}

const service = new EngineService({
  ownEngine,
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as number),
  startEngine: async (bytes, endpoints, onEvent): Promise<RunningEngine> => {
    await init({ module_or_path: bytes });
    const host = new EngineHost(
      {
        engine: new EngineHandle(Date.now(), ENGINE_RETRY_MS),
        endpoints,
        fetch: (url, request) => fetch(url, { ...request, credentials: "omit", referrerPolicy: "no-referrer" }),
        openSocket: (url) => new WebSocket(url),
        now: () => Date.now(),
        setTimer: (run, ms) => setTimeout(run, ms),
        clearTimer: (handle) => clearTimeout(handle as number),
      },
      onEvent,
    );
    return host;
  },
});

const scope = globalThis as unknown as { onconnect: ((event: MessageEvent) => void) | null };
scope.onconnect = (event) => {
  const port = event.ports[0];
  if (!port) return;
  port.onmessage = (message: MessageEvent<PageToWorker>) => void service.receive(port, message.data);
  port.start();
};
