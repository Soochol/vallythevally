import init, { EngineHandle } from "../../wasm/engine/engine.js";
import { VaultStore } from "../store";
import { resolveAccumulateHook, type AccumulateRegistrationModule } from "./accumulateHook";
import { EngineHost } from "./host";
import { parseVaultBroadcast, VAULT_CHANGED_CHANNEL } from "./keys";
import { workerOrderAudit } from "./orderBatch";
import type { ControlToWorker } from "./portProtocol";
import { checkPublicIp } from "./publicIp";
import { EngineService, type RunningEngine, type VaultSignal } from "./service";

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

function waitEngineOwnership(): Promise<boolean> {
  return new Promise((resolve) => {
    void navigator.locks
      .request(ENGINE_LOCK, { mode: "exclusive" }, () => {
        resolve(true);
        return new Promise<never>(() => undefined);
      })
      .catch(() => resolve(false));
  });
}

function watchTab(lockName: string, onGone: () => void): () => void {
  const controller = new AbortController();
  void navigator.locks
    .request(lockName, { mode: "exclusive", signal: controller.signal }, () => undefined)
    .then(
      () => {
        if (!controller.signal.aborted) onGone();
      },
      () => undefined,
    );
  return () => controller.abort();
}

function onVaultChange(onSignal: (signal: VaultSignal) => void): () => void {
  if (typeof BroadcastChannel !== "function") return () => undefined;
  const channel = new BroadcastChannel(VAULT_CHANGED_CHANNEL);
  channel.onmessage = (event) => {
    const parsed = parseVaultBroadcast(event.data);
    if (parsed !== null) onSignal(parsed);
  };
  return () => channel.close();
}

let baseStorePromise: Promise<VaultStore> | null = null;

function openBaseStore(): Promise<VaultStore> {
  if (baseStorePromise) return baseStorePromise;
  const opening = VaultStore.open();
  baseStorePromise = opening;
  opening.catch(() => {
    if (baseStorePromise === opening) baseStorePromise = null;
  });
  return opening;
}

const accumulateModules = import.meta.glob<AccumulateRegistrationModule>("../../accumulate-engine/register.ts", { eager: true });

const service = new EngineService({
  now: () => Date.now(),
  epochNow: () => performance.timeOrigin + performance.now(),
  ownEngine,
  waitEngineOwnership,
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as number),
  openStore: async (account) => (await openBaseStore()).forAccount(account),
  createAudit: (auditOrigin) =>
    workerOrderAudit({
      baseUrl: auditOrigin,
      fetch: (url, request) => fetch(url, request),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle as number),
    }),
  checkPublicIp: () => checkPublicIp({ fetch: (url, init) => fetch(url, init), signal: () => AbortSignal.timeout(8_000) }),
  watchTab,
  onVaultChange,
  accumulate: resolveAccumulateHook(accumulateModules),
  startEngine: async (bytes, endpoints, onEvent, onMarket, hooks): Promise<RunningEngine> => {
    await init({ module_or_path: bytes });
    const kisBridge = hooks.kisBridge ?? null;
    const host = new EngineHost(
      {
        engine: EngineHandle.withCapabilities(Date.now(), ENGINE_RETRY_MS, kisBridge !== null),
        endpoints,
        kisBridge,
        fetch: (url, request) => fetch(url, { ...request, credentials: "omit", referrerPolicy: "no-referrer" }),
        openSocket: (url, protocols) => (protocols && protocols.length > 0 ? new WebSocket(url, [...protocols]) : new WebSocket(url)),
        now: () => Date.now(),
        setTimer: (run, ms) => setTimeout(run, ms),
        clearTimer: (handle) => clearTimeout(handle as number),
        measure: hooks.measure,
        epochNow: hooks.epochNow,
        beforeOrderSend: hooks.beforeOrderSend,
        onOrderSend: hooks.onOrderSend,
      },
      onEvent,
      onMarket,
    );
    return host;
  },
});

const scope = globalThis as unknown as { onconnect: ((event: MessageEvent) => void) | null };
scope.onconnect = (event) => {
  const control = event.ports[0];
  if (!control) return;
  control.onmessage = (message: MessageEvent<ControlToWorker>) => {
    const appPort = message.ports?.[0];
    if (appPort) {
      appPort.onmessage = (appMessage: MessageEvent) => void service.receiveApp(appPort, appMessage.data);
      appPort.start();
    }
    void service.receiveControl(control, message.data, appPort);
  };
  control.start();
};
