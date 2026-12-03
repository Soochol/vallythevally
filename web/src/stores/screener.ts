import { create } from "zustand";
import type { KstDate } from "../api/generated/KstDate";
import type { Screen } from "../api/generated/Screen";
import type { ScreenerResult } from "../api/generated/ScreenerResult";
import type { ScreenerStatus } from "../api/generated/ScreenerStatus";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { ApiRequestError } from "../api/http";
import { runScreen } from "../api/screener";
import { DEFAULT_SORT, hasPendingRefetch, isUpdating, type MinuteScreenPeriod, type ResultSort, type ScreenerExtraColumn } from "../lib/screener";

interface CompletedRun {
  result: ScreenerResult;
  storeVersion: number;
}

export type ScreenRun =
  | { kind: "running"; screen: Screen; key: string; shown: CompletedRun | null }
  | ({ kind: "done"; screen: Screen; key: string } & CompletedRun)
  | { kind: "failed"; screen: Screen; key: string; shown: CompletedRun | null; error: ApiRequestError };

export type Rerun =
  | { kind: "new_day"; day: KstDate }
  | { kind: "store_changed" }
  | { kind: "minute_confirmed"; period: MinuteScreenPeriod; barStart: UnixSeconds };

interface SeenStore {
  contents: string;
  updating: boolean;
}

interface AutoRerunTarget {
  screen: Screen;
  key: string;
}

interface ScreenerState {
  runs: Readonly<Record<string, ScreenRun>>;
  sort: ResultSort;
  storeVersion: number;
  seen: SeenStore | null;
  autoRerunScreenId: string | null;
  autoRerunTarget: AutoRerunTarget | null;
  extraColumns: readonly ScreenerExtraColumn[];
  hiddenAutoColumns: readonly ScreenerExtraColumn[];
  showBars: boolean;
  followMinutePeriod: boolean;
  setSort(sort: ResultSort): void;
  toggleColumn(column: ScreenerExtraColumn, autoShown: boolean): void;
  resetColumns(): void;
  setShowBars(show: boolean): void;
  setFollowMinutePeriod(follow: boolean): void;
  run(screen: Screen): Promise<void>;
  beginLivePoll(screen: Screen): void;
  recordLiveResult(screen: Screen, result: ScreenerResult): void;
  recordLiveError(screen: Screen, error: ApiRequestError): void;
  clearLiveFailure(screen: Screen): void;
  cancelAutoRerun(): void;
  seeStatus(status: ScreenerStatus): void;
}

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, field]) => [key, canonical(field)]));
};

const normalizeScreen = (screen: Screen): Screen => {
  if (screen.minuteBars !== "confirmed") return screen;
  const { minuteBars: _defaultMode, ...rest } = screen;
  return rest;
};

export const screenKey = (screen: Screen) => JSON.stringify(canonical(normalizeScreen(screen)));

const matching = (run: ScreenRun | undefined, key: string) => (run?.key === key ? run : null);

export const runOf = (runs: ScreenerState["runs"], screen: Screen): ScreenRun | null => matching(runs[screen.id], screenKey(screen));

function completedRun(run: ScreenRun | null): CompletedRun | null {
  if (run?.kind === "done") return run;
  return run?.shown ?? null;
}

export function shownResult(run: ScreenRun | null): ScreenerResult | null {
  return completedRun(run)?.result ?? null;
}

export function rerunReason(run: ScreenRun | null, storeVersion: number, status: ScreenerStatus | undefined): Rerun | null {
  const completed = completedRun(run);
  if (completed === null || status === undefined) return null;
  if (status.lastDay !== null && status.lastDay > completed.result.asOf) return { kind: "new_day", day: status.lastDay };
  return completed.storeVersion === storeVersion ? null : { kind: "store_changed" };
}

const seenOf = ({ lastDay, fullHistory, unconfirmed, refetch }: ScreenerStatus, updating: boolean): SeenStore => ({
  contents: `${lastDay}|${fullHistory.done}|${fullHistory.total}|${unconfirmed}|${refetch.pendingCount}|${refetch.fullRefetchPending ? 1 : 0}|${refetch.persistentMismatchCount}`,
  updating,
});

const asApiError = (e: unknown) => (e instanceof ApiRequestError ? e : new ApiRequestError("internal", e instanceof Error ? e.message : String(e)));

export const useScreenerStore = create<ScreenerState>()((set, get) => {
  const record = (run: ScreenRun) => set((s) => ({ runs: { ...s.runs, [run.screen.id]: run } }));
  return {
    runs: {},
    sort: DEFAULT_SORT,
    storeVersion: 0,
    seen: null,
    autoRerunScreenId: null,
    autoRerunTarget: null,
    extraColumns: [],
    hiddenAutoColumns: [],
    showBars: true,
    followMinutePeriod: true,
    setSort: (sort) => set({ sort }),
    toggleColumn: (column, autoShown) =>
      set((s) => {
        const currentlyOn = autoShown ? !s.hiddenAutoColumns.includes(column) : s.extraColumns.includes(column);
        if (autoShown) {
          return {
            hiddenAutoColumns: currentlyOn
              ? [...s.hiddenAutoColumns, column]
              : s.hiddenAutoColumns.filter((c) => c !== column),
          };
        }
        return {
          extraColumns: currentlyOn
            ? s.extraColumns.filter((c) => c !== column)
            : [...s.extraColumns, column],
        };
      }),
    resetColumns: () => set({ extraColumns: [], hiddenAutoColumns: [], showBars: true }),
    setShowBars: (showBars) => set({ showBars }),
    setFollowMinutePeriod: (followMinutePeriod) => set({ followMinutePeriod }),
    cancelAutoRerun: () => set((s) => (s.autoRerunScreenId === null && s.autoRerunTarget === null ? s : { autoRerunScreenId: null, autoRerunTarget: null })),
    beginLivePoll: (screen) => {
      const snapshot = structuredClone(screen);
      const key = screenKey(snapshot);
      set((s) => {
        const existing = matching(s.runs[snapshot.id], key);
        if (existing?.kind === "done") return s;
        return {
          runs: { ...s.runs, [snapshot.id]: { kind: "running", screen: snapshot, key, shown: completedRun(existing) } },
          autoRerunScreenId: null,
          autoRerunTarget: null,
        };
      });
    },
    recordLiveResult: (screen, result) => {
      const snapshot = structuredClone(screen);
      const key = screenKey(snapshot);
      set((s) => ({
        runs: { ...s.runs, [snapshot.id]: { kind: "done", screen: snapshot, key, result, storeVersion: s.storeVersion } },
        autoRerunScreenId: s.autoRerunScreenId === snapshot.id ? null : s.autoRerunScreenId,
        autoRerunTarget: s.autoRerunScreenId === snapshot.id ? null : s.autoRerunTarget,
      }));
    },
    recordLiveError: (screen, error) => {
      const snapshot = structuredClone(screen);
      const key = screenKey(snapshot);
      set((s) => {
        const shown = completedRun(matching(s.runs[snapshot.id], key));
        const armed = error.reason === "refetch_started";
        return {
          runs: { ...s.runs, [snapshot.id]: { kind: "failed", screen: snapshot, key, shown, error } },
          autoRerunScreenId: armed ? snapshot.id : s.autoRerunScreenId === snapshot.id ? null : s.autoRerunScreenId,
          autoRerunTarget: s.autoRerunScreenId === snapshot.id ? null : s.autoRerunTarget,
        };
      });
    },
    clearLiveFailure: (screen) => {
      const key = screenKey(screen);
      set((s) => {
        const current = matching(s.runs[screen.id], key);
        if (current?.kind !== "failed" || current.shown === null) return s;
        return {
          runs: { ...s.runs, [screen.id]: { kind: "done", screen: current.screen, key, ...current.shown } },
        };
      });
    },
    run: async (screen) => {
      const snapshot = structuredClone(screen);
      const key = screenKey(snapshot);
      const storeVersion = get().storeVersion;
      const pending: ScreenRun = { kind: "running", screen: snapshot, key, shown: completedRun(matching(get().runs[snapshot.id], key)) };
      set((s) => ({ runs: { ...s.runs, [snapshot.id]: pending }, autoRerunScreenId: null, autoRerunTarget: null }));
      try {
        const result = await runScreen(snapshot);
        if (get().runs[snapshot.id] === pending) record({ kind: "done", screen: snapshot, key, result, storeVersion });
      } catch (e) {
        const error = asApiError(e);
        if (get().runs[snapshot.id] === pending) {
          const armed = error.reason === "refetch_started";
          set((s) => ({
            runs: { ...s.runs, [snapshot.id]: { kind: "failed", screen: snapshot, key, shown: pending.shown, error } },
            autoRerunScreenId: armed ? snapshot.id : s.autoRerunScreenId === snapshot.id ? null : s.autoRerunScreenId,
            autoRerunTarget: armed ? { screen: snapshot, key } : s.autoRerunScreenId === snapshot.id ? null : s.autoRerunTarget,
          }));
        }
      }
    },
    seeStatus: (status) => {
      let rerunScreen: Screen | null = null;
      set((s) => {
        const updating = isUpdating(status);
        const next = seenOf(status, updating);
        const finishedUpdating = s.seen?.updating === true && !updating;
        const failedUpdate = status.update !== null && status.update.error !== null;
        let autoRerunScreenId = s.autoRerunScreenId;
        let autoRerunTarget = s.autoRerunTarget;
        if (autoRerunTarget !== null) {
          if (failedUpdate) {
            autoRerunScreenId = null;
            autoRerunTarget = null;
          } else if (status.update === null && !hasPendingRefetch(status)) {
            const current = s.runs[autoRerunTarget.screen.id];
            if (current?.kind === "failed" && current.key === autoRerunTarget.key && current.error.reason === "refetch_started") {
              rerunScreen = autoRerunTarget.screen;
            }
            autoRerunScreenId = null;
            autoRerunTarget = null;
          }
        }
        const seenUnchanged = s.seen?.contents === next.contents && s.seen.updating === next.updating;
        const rerunUnchanged = autoRerunScreenId === s.autoRerunScreenId && autoRerunTarget === s.autoRerunTarget;
        if (seenUnchanged && rerunUnchanged) return s;
        const changed = s.seen !== null && (s.seen.contents !== next.contents || finishedUpdating);
        return {
          seen: next,
          storeVersion: s.storeVersion + (changed ? 1 : 0),
          autoRerunScreenId,
          autoRerunTarget,
        };
      });
      if (rerunScreen !== null) {
        void get().run(rerunScreen);
      }
    },
  };
});
