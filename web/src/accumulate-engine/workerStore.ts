import { create } from "zustand";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { AccumulateWorkerSnapshot } from "./protocol";

export interface AccumulateWorkerStoreState {
  readonly snapshot: AccumulateWorkerSnapshot | null;
  readonly detailReasons: Readonly<Record<string, string>>;
  readonly lastRunAtMs: number | null;
  setSnapshot(snapshot: AccumulateWorkerSnapshot | null): void;
  noteRun(record: AccumulateRunRecord, detailReason?: string): void;
  reset(): void;
}

export const useAccumulateWorkerStore = create<AccumulateWorkerStoreState>()((set) => ({
  snapshot: null,
  detailReasons: {},
  lastRunAtMs: null,
  setSnapshot: (snapshot) => set({ snapshot }),
  noteRun: (record, detailReason) =>
    set((state) => ({
      lastRunAtMs: record.atMs,
      detailReasons:
        detailReason === undefined
          ? state.detailReasons
          : { ...state.detailReasons, [`${record.ruleId}|${record.runDate}`]: detailReason },
    })),
  reset: () => set({ snapshot: null, detailReasons: {}, lastRunAtMs: null }),
}));
