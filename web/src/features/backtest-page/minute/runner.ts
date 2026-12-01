import type { BacktestDiagnostic } from "../../../api/generated/BacktestDiagnostic";
import type { BacktestParamValue } from "../../../api/generated/BacktestParamValue";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import type { FromRunner, MinuteBars, ToRunner } from "./protocol";

export interface RunnerWorker {
  postMessage(msg: ToRunner): void;
  onmessage: ((e: MessageEvent<FromRunner>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

export type MinuteOutcome =
  | { readonly kind: "done"; readonly result: BacktestResult }
  | { readonly kind: "invalid"; readonly diagnostics: BacktestDiagnostic[] }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "superseded" };

export interface MinuteRunner {
  run(source: string, params: readonly BacktestParamValue[], stocks: readonly MinuteBars[]): Promise<MinuteOutcome>;
  dispose(): void;
}

export function createMinuteRunner(makeWorker: () => RunnerWorker): MinuteRunner {
  let worker: RunnerWorker | null = null;
  let broken: string | null = null;
  let latest = 0;
  const waiting = new Map<number, (outcome: MinuteOutcome) => void>();
  const settle = (id: number, outcome: MinuteOutcome) => {
    waiting.get(id)?.(outcome);
    waiting.delete(id);
  };
  const failAll = (message: string) => {
    broken = message;
    for (const id of [...waiting.keys()]) settle(id, { kind: "failed", message });
  };
  const ensure = (): RunnerWorker => {
    if (worker) return worker;
    const made = makeWorker();
    made.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === "fatal") return failAll(msg.message);
      if (msg.id !== latest) return settle(msg.id, { kind: "superseded" });
      const run = msg.run;
      if (run.kind === "done") settle(msg.id, { kind: "done", result: { ...(run.result as BacktestResult), elapsedMs: msg.elapsedMs } });
      else if (run.kind === "invalid") settle(msg.id, { kind: "invalid", diagnostics: run.diagnostics });
      else settle(msg.id, { kind: "failed", message: run.message });
    };
    made.onerror = (e) => failAll(`분봉 실행기가 멈췄습니다: ${e.message}`);
    worker = made;
    return made;
  };
  return {
    run(source, params, stocks) {
      if (broken !== null) return Promise.resolve({ kind: "failed", message: broken });
      for (const id of [...waiting.keys()]) settle(id, { kind: "superseded" });
      const id = ++latest;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        ensure().postMessage({ type: "run", id, source, params, stocks });
      });
    },
    dispose() {
      for (const id of [...waiting.keys()]) settle(id, { kind: "superseded" });
      worker?.terminate();
      worker = null;
    },
  };
}

export function browserMinuteRunner(): MinuteRunner {
  return createMinuteRunner(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "minute-backtest" }) as unknown as RunnerWorker);
}
