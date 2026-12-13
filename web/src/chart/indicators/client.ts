import type { FromWorker, ToWorker } from "./protocol";

export interface WorkerLike {
  postMessage(msg: ToWorker, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate?(): void;
}

export interface IndicatorPort {
  readonly chart: number;
  post(msg: ToWorker, transfer?: Transferable[]): void;
  warm?(): void;
  recover?(): boolean;
  close(): void;
}

export interface PortListener {
  message(m: Exclude<FromWorker, { type: "fatal" }>): void;
  broken(message: string): void;
}

export type OpenPort = (listener: PortListener) => IndicatorPort;

const MAX_WORKER_RECOVERIES = 1;

export function createHub(makeWorker: () => WorkerLike, maxRecoveries = MAX_WORKER_RECOVERIES): OpenPort {
  let worker: WorkerLike | null = null;
  let brokenWith: string | null = null;
  let recoveries = 0;
  let nextChart = 0;
  const listeners = new Map<number, PortListener>();

  const breakAll = (message: string) => {
    if (brokenWith !== null) return;
    brokenWith = message;
    const dead = worker;
    worker = null;
    if (dead) {
      dead.onmessage = null;
      dead.onerror = null;
      dead.terminate?.();
    }
    for (const l of listeners.values()) l.broken(message);
  };

  const tryRecover = (): boolean => {
    if (brokenWith === null) return true;
    if (recoveries >= maxRecoveries) return false;
    recoveries += 1;
    brokenWith = null;
    return true;
  };

  const ensure = (): WorkerLike | null => {
    if (worker || brokenWith !== null) return worker;
    try {
      worker = makeWorker();
    } catch (e) {
      breakAll(e instanceof Error ? e.message : String(e));
      return null;
    }
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "fatal") return breakAll(m.message);
      recoveries = 0;
      listeners.get(m.chart)?.message(m);
    };
    worker.onerror = (e) => breakAll(e.message || "지표 워커 오류");
    return worker;
  };

  return (listener) => {
    const chart = ++nextChart;
    listeners.set(chart, listener);
    if (brokenWith !== null) {
      const message = brokenWith;
      queueMicrotask(() => {
        if (brokenWith === message) listeners.get(chart)?.broken(message);
      });
    }
    return {
      chart,
      recover: tryRecover,
      post: (msg, transfer = []) => {
        if (brokenWith !== null && (msg.type !== "create" || !tryRecover())) return;
        if (!worker && msg.type === "drop") return;
        ensure()?.postMessage(msg, transfer);
      },
      warm: () => {
        if (brokenWith === null) ensure();
      },
      close: () => {
        if (!listeners.delete(chart)) return;
        if (brokenWith === null && worker) worker.postMessage({ type: "drop", chart, ids: "all" }, []);
      },
    };
  };
}

export const openIndicatorPort: OpenPort = createHub(
  () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "indicators" }) as unknown as WorkerLike,
);
