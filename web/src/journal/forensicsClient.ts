import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { ForensicsDayInput, FromForensicsWorker, ToForensicsWorker } from "./forensicsProtocol";

export interface ForensicsWorkerLike {
  postMessage(message: ToForensicsWorker): void;
  onmessage: ((event: MessageEvent<FromForensicsWorker>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface ForensicsClient {
  compute(input: ForensicsDayInput, signal?: AbortSignal): Promise<ExecutionForensics>;
  dispose(): void;
}

interface PendingJob {
  readonly resolve: (result: ExecutionForensics) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

function abortError(): Error {
  return new DOMException("Aborted", "AbortError");
}

export function createForensicsClient(makeWorker: () => ForensicsWorkerLike): ForensicsClient {
  let worker: ForensicsWorkerLike | null = null;
  let latestId = 0;
  const pending = new Map<number, PendingJob>();

  const settle = (id: number, run: (job: PendingJob) => void) => {
    const job = pending.get(id);
    if (job === undefined) return;
    pending.delete(id);
    job.cleanup();
    run(job);
  };

  const resetWorker = () => {
    const active = worker;
    worker = null;
    if (active !== null) {
      active.onmessage = null;
      active.onerror = null;
      active.terminate();
    }
  };

  const failAll = (message: string) => {
    resetWorker();
    for (const id of [...pending.keys()]) {
      settle(id, (job) => job.reject(new Error(message)));
    }
  };

  const ensureWorker = (): ForensicsWorkerLike => {
    if (worker !== null) return worker;
    const created = makeWorker();
    created.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === "fatal") return failAll(msg.message);
      if (msg.id !== latestId) {
        return settle(msg.id, (job) => job.reject(abortError()));
      }
      if (msg.type === "done") {
        settle(msg.id, (job) => job.resolve(msg.result));
      } else {
        settle(msg.id, (job) => job.reject(new Error(msg.message)));
      }
    };
    created.onerror = (event) => failAll(`체결 분석 작업이 중단되었습니다: ${event.message}`);
    worker = created;
    return created;
  };

  return {
    compute(input, signal) {
      if (signal?.aborted) return Promise.reject(abortError());
      for (const id of [...pending.keys()]) {
        settle(id, (job) => job.reject(abortError()));
      }
      const id = ++latestId;
      const inputJson = JSON.stringify(input);
      return new Promise<ExecutionForensics>((resolve, reject) => {
        const onAbort = () => {
          settle(id, (job) => job.reject(abortError()));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        pending.set(id, {
          resolve,
          reject,
          cleanup: () => signal?.removeEventListener("abort", onAbort),
        });
        ensureWorker().postMessage({ type: "compute", id, inputJson });
      });
    },
    dispose() {
      for (const id of [...pending.keys()]) {
        settle(id, (job) => job.reject(abortError()));
      }
      resetWorker();
    },
  };
}

let sharedClient: ForensicsClient | null = null;

export function browserForensicsClient(): ForensicsClient {
  if (sharedClient === null) {
    sharedClient = createForensicsClient(
      () => new Worker(new URL("./forensicsWorker.ts", import.meta.url), { type: "module", name: "journal-forensics" }) as unknown as ForensicsWorkerLike,
    );
  }
  return sharedClient;
}
