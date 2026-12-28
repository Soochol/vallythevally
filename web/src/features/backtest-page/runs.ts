import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { StrategyOrigin } from "../../api/generated/StrategyOrigin";
import type { Located } from "./codeText";
import { nameOf } from "./drawer";

export type VerdictLight = "ok" | "warn" | "bad";

export interface RunMetricsSummary {
  totalReturn: number;
  cagr: number | null;
  maxDrawdown: number;
  sharpe: number | null;
  trades: number;
  winRate: number | null;
}

export interface RunParamValue {
  name: string;
  value: number;
}

export interface ExperimentRun {
  id: string;
  seq: number;
  strategyKey: string;
  name: string;
  fingerprint: string;
  source: string;
  origin?: StrategyOrigin;
  params: RunParamValue[];
  generation: number;
  firstDay: string | null;
  lastDay: string | null;
  metrics: RunMetricsSummary;
  verdict: VerdictLight;
  memo: string;
  ranAt: number;
}

export interface ParamChange {
  name: string;
  a: number | null;
  b: number | null;
}

export interface RunStore {
  list(strategyKey: string): Promise<ExperimentRun[]>;
  save(run: ExperimentRun, limit?: number): Promise<ExperimentRun[]>;
  updateMemo(id: string, memo: string): Promise<void>;
  remove(id: string): Promise<void>;
}

export const MAX_RUNS_PER_STRATEGY = 50;

const DB_NAME = "vally.backtest.runs";
const DB_VERSION = 1;
const STORE_NAME = "runs";
const STRATEGY_INDEX = "by_strategy";

export function codeFingerprint(source: string): string {
  const normalized = source.trim();
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function extractRunParams(located: Located | null, result: BacktestResult): RunParamValue[] {
  if (located && located.params.length > 0) {
    return located.params.map((p) => ({
      name: p.label ?? p.name ?? `param ${p.id + 1}`,
      value: p.value,
    }));
  }
  return result.params.map((value, index) => ({
    name: `param ${index + 1}`,
    value,
  }));
}

export function nextSeq(runs: ReadonlyArray<ExperimentRun>): number {
  let max = 0;
  for (const run of runs) {
    if (run.seq > max) max = run.seq;
  }
  return max + 1;
}

export function buildRun(input: {
  id: string;
  seq: number;
  strategyKey: string;
  source: string;
  origin?: StrategyOrigin;
  located: Located | null;
  result: BacktestResult;
  verdict: VerdictLight;
  memo?: string;
  ranAt?: number;
}): ExperimentRun {
  const { result } = input;
  return {
    id: input.id,
    seq: input.seq,
    strategyKey: input.strategyKey,
    name: nameOf(input.source),
    fingerprint: codeFingerprint(input.source),
    source: input.source,
    ...(input.origin && { origin: input.origin }),
    params: extractRunParams(input.located, result),
    generation: result.generation,
    firstDay: result.firstDay,
    lastDay: result.lastDay,
    metrics: {
      totalReturn: result.metrics.totalReturn,
      cagr: result.metrics.cagr,
      maxDrawdown: result.metrics.maxDrawdown,
      sharpe: result.metrics.sharpe,
      trades: result.metrics.positions,
      winRate: result.metrics.positionWinRate,
    },
    verdict: input.verdict,
    memo: input.memo ?? "",
    ranAt: input.ranAt ?? Date.now(),
  };
}

export function sortRuns(runs: ReadonlyArray<ExperimentRun>): ExperimentRun[] {
  return [...runs].sort((a, b) => b.ranAt - a.ranAt || b.seq - a.seq || b.id.localeCompare(a.id));
}

export function pruneStrategyRuns(runs: ReadonlyArray<ExperimentRun>, limit = MAX_RUNS_PER_STRATEGY): { kept: ExperimentRun[]; droppedIds: string[] } {
  const ordered = sortRuns(runs);
  const kept = ordered.slice(0, Math.max(0, limit));
  const droppedIds = ordered.slice(Math.max(0, limit)).map((r) => r.id);
  return { kept, droppedIds };
}

export function paramDiff(a: ReadonlyArray<RunParamValue>, b: ReadonlyArray<RunParamValue>): ParamChange[] {
  const mapA = new Map(a.map((p) => [p.name, p.value]));
  const mapB = new Map(b.map((p) => [p.name, p.value]));
  const names = [...new Set([...mapA.keys(), ...mapB.keys()])];
  const changes: ParamChange[] = [];
  for (const name of names) {
    const va = mapA.get(name) ?? null;
    const vb = mapB.get(name) ?? null;
    if (va !== vb) changes.push({ name, a: va, b: vb });
  }
  return changes;
}

export function generationChanged(run: Pick<ExperimentRun, "generation">, result: Pick<BacktestResult, "generation">): boolean {
  return run.generation !== result.generation;
}

export function createMemoryRunStore(initial: ReadonlyArray<ExperimentRun> = []): RunStore {
  const items = new Map<string, ExperimentRun>(initial.map((r) => [r.id, r]));
  const listFor = (strategyKey: string) => sortRuns([...items.values()].filter((r) => r.strategyKey === strategyKey));
  return {
    async list(strategyKey) {
      return listFor(strategyKey);
    },
    async save(run, limit = MAX_RUNS_PER_STRATEGY) {
      items.set(run.id, run);
      const { kept, droppedIds } = pruneStrategyRuns(listFor(run.strategyKey), limit);
      for (const id of droppedIds) items.delete(id);
      return kept;
    },
    async updateMemo(id, memo) {
      const existing = items.get(id);
      if (existing) items.set(id, { ...existing, memo });
    },
    async remove(id) {
      items.delete(id);
    },
  };
}

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB 요청 실패"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB 트랜잭션 실패"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB 트랜잭션 중단"));
  });
}

function openRunsDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex(STRATEGY_INDEX, "strategyKey", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB 열기 실패"));
  });
}

export function createIndexedDbRunStore(factory: IDBFactory): RunStore {
  let dbPromise: Promise<IDBDatabase> | null = null;
  const db = () => {
    dbPromise ??= openRunsDb(factory).catch((error) => {
      dbPromise = null;
      throw error;
    });
    return dbPromise;
  };
  return {
    async list(strategyKey) {
      const conn = await db();
      const tx = conn.transaction(STORE_NAME, "readonly");
      const index = tx.objectStore(STORE_NAME).index(STRATEGY_INDEX);
      const rows = (await requestPromise(index.getAll(strategyKey))) as ExperimentRun[];
      return sortRuns(rows);
    },
    async save(run, limit = MAX_RUNS_PER_STRATEGY) {
      const conn = await db();
      const tx = conn.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(run);
      const rows = (await requestPromise(store.index(STRATEGY_INDEX).getAll(run.strategyKey))) as ExperimentRun[];
      const { kept, droppedIds } = pruneStrategyRuns(rows, limit);
      for (const id of droppedIds) store.delete(id);
      await transactionDone(tx);
      return kept;
    },
    async updateMemo(id, memo) {
      const conn = await db();
      const tx = conn.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const existing = (await requestPromise(store.get(id))) as ExperimentRun | undefined;
      if (existing) store.put({ ...existing, memo });
      await transactionDone(tx);
    },
    async remove(id) {
      const conn = await db();
      const tx = conn.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
      await transactionDone(tx);
    },
  };
}

let sharedStore: RunStore | null = null;

export function getRunStore(): RunStore {
  if (sharedStore) return sharedStore;
  try {
    if (typeof window !== "undefined" && "indexedDB" in window && window.indexedDB) {
      sharedStore = createIndexedDbRunStore(window.indexedDB);
      return sharedStore;
    }
  } catch {
    sharedStore = createMemoryRunStore();
    return sharedStore;
  }
  sharedStore = createMemoryRunStore();
  return sharedStore;
}
