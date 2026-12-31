import { create } from "zustand";
import type { KstDate } from "../api/generated/KstDate";
import type { Screen } from "../api/generated/Screen";
import type { ScreenerHistoryRefusal } from "../api/generated/ScreenerHistoryRefusal";
import type { ScreenerHistoryRequest } from "../api/generated/ScreenerHistoryRequest";
import type { ScreenerHistoryResult } from "../api/generated/ScreenerHistoryResult";
import type { ScreenerHistorySort } from "../api/generated/ScreenerHistorySort";
import type { ScreenerResult } from "../api/generated/ScreenerResult";
import type { ScreenerStatus } from "../api/generated/ScreenerStatus";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { ApiRequestError } from "../api/http";
import { runScreen, runScreenHistory, ScreenerHistoryRefusedError } from "../api/screener";
import type { WindowId } from "../layout/kinds";
import { codeStamp, screenHold } from "../lib/customCondition";
import { DEFAULT_SORT, hasPendingRefetch, isUpdating, type PastDateRange, type ResultSort, type ScreenerExtraColumn } from "../lib/screener";
import type { ScreenerColumnPrefs } from "./settingsPeek";
import { useCustomIndicators } from "./customIndicators";

export type ScreenerMode = "today" | "past";

export const DEFAULT_PAST_SORT: ScreenerHistorySort = "day_desc";

export interface PastSelection {
  readonly symbol: SymbolCode;
  readonly day: KstDate;
}

interface PastSearch {
  readonly screen: Screen;
  readonly stamp: string;
  readonly from: KstDate;
  readonly to: KstDate;
  readonly sort: ScreenerHistorySort;
}

export interface PastShown {
  readonly result: ScreenerHistoryResult;
  readonly screenKey: string;
}

export type PastRun =
  | { kind: "idle" }
  | (PastSearch & { kind: "running"; shown: PastShown | null })
  | (PastSearch & { kind: "done"; result: ScreenerHistoryResult })
  | (PastSearch & { kind: "refused"; shown: PastShown | null; message: string; refused: readonly ScreenerHistoryRefusal[] })
  | (PastSearch & { kind: "failed"; shown: PastShown | null; error: ApiRequestError });

export interface PastWindowState {
  readonly mode: ScreenerMode;
  readonly range: PastDateRange | null;
  readonly sort: ScreenerHistorySort;
  readonly run: PastRun;
  readonly selected: PastSelection | null;
}

export const DEFAULT_PAST_WINDOW: PastWindowState = {
  mode: "today",
  range: null,
  sort: DEFAULT_PAST_SORT,
  run: { kind: "idle" },
  selected: null,
};

export const pastWindowKey = (id: WindowId | null): string => id ?? "__default__";

export const pastWindowOf = (windows: Readonly<Record<string, PastWindowState>>, key: string): PastWindowState =>
  windows[key] ?? DEFAULT_PAST_WINDOW;

export function pastShownOf(run: PastRun): PastShown | null {
  if (run.kind === "done") return { result: run.result, screenKey: screenKey(run.screen) };
  if (run.kind === "idle") return null;
  return run.shown;
}

export const searchOf = ({ screen, stamp, from, to, sort }: PastSearch): PastSearch => ({ screen, stamp, from, to, sort });

export const pastShownResult = (run: PastRun): ScreenerHistoryResult | null => pastShownOf(run)?.result ?? null;

interface CompletedRun {
  result: ScreenerResult;
}

export type ScreenRun =
  | { kind: "running"; screen: Screen; key: string; shown: CompletedRun | null }
  | ({ kind: "done"; screen: Screen; key: string } & CompletedRun)
  | { kind: "failed"; screen: Screen; key: string; shown: CompletedRun | null; error: ApiRequestError };

interface SeenStore {
  contents: string;
  updating: boolean;
}

interface AutoRerunTarget {
  screen: Screen;
  key: string;
}

const withToggled = (columns: readonly ScreenerExtraColumn[], column: ScreenerExtraColumn) => (columns.includes(column) ? columns.filter((c) => c !== column) : [...columns, column]);

export function toggledColumn<T extends Pick<ScreenerColumnPrefs, "extraColumns" | "hiddenAutoColumns">>({ extraColumns, hiddenAutoColumns }: T, column: ScreenerExtraColumn, autoShown: boolean): Partial<ScreenerColumnPrefs> {
  return autoShown ? { hiddenAutoColumns: withToggled(hiddenAutoColumns, column) } : { extraColumns: withToggled(extraColumns, column) };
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
  followPastDay: boolean;
  pastWindows: Readonly<Record<string, PastWindowState>>;
  setSort(sort: ResultSort): void;
  toggleColumn(column: ScreenerExtraColumn, autoShown: boolean): void;
  resetColumns(): void;
  setShowBars(show: boolean): void;
  setFollowMinutePeriod(follow: boolean): void;
  setFollowPastDay(follow: boolean): void;
  setWindowMode(windowKey: string, mode: ScreenerMode): void;
  setPastRange(windowKey: string, range: PastDateRange): void;
  setPastSort(windowKey: string, sort: ScreenerHistorySort): void;
  setPastSelected(windowKey: string, selected: PastSelection | null): void;
  clearPastRun(windowKey: string): void;
  runHistory(windowKey: string, req: ScreenerHistoryRequest): Promise<void>;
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

const searchedPart = ({ name: _name, ...screen }: Screen): Omit<Screen, "name"> => {
  if (screen.minuteBars !== "confirmed") return screen;
  const { minuteBars: _defaultMode, ...rest } = screen;
  return rest;
};

export const stableJson = (value: unknown) => JSON.stringify(canonical(value));

export const screenKey = (screen: Screen) => stableJson(searchedPart(screen));

const matching = (run: ScreenRun | undefined, key: string) => (run?.key === key ? run : null);

export const runOf = (runs: ScreenerState["runs"], screen: Screen): ScreenRun | null => matching(runs[screen.id], screenKey(screen));

function completedRun(run: ScreenRun | null): CompletedRun | null {
  if (run?.kind === "done") return run;
  return run?.shown ?? null;
}

export function shownResult(run: ScreenRun | null): ScreenerResult | null {
  return completedRun(run)?.result ?? null;
}

const seenOf = ({ lastDay, fullHistory, unconfirmed, refetch }: ScreenerStatus, updating: boolean): SeenStore => ({
  contents: `${lastDay}|${fullHistory.done}|${fullHistory.total}|${unconfirmed}|${refetch.pendingCount}|${refetch.fullRefetchPending ? 1 : 0}|${refetch.persistentMismatchCount}`,
  updating,
});

const asApiError = (e: unknown) => (e instanceof ApiRequestError ? e : new ApiRequestError("internal", e instanceof Error ? e.message : String(e)));

const pastControllers = new Map<string, AbortController>();

function abortPastRequest(windowKey: string): void {
  const existing = pastControllers.get(windowKey);
  if (existing) {
    existing.abort();
    pastControllers.delete(windowKey);
  }
}

export const useScreenerStore = create<ScreenerState>()((set, get) => {
  const record = (run: ScreenRun) => set((s) => ({ runs: { ...s.runs, [run.screen.id]: run } }));
  const updatePastWindow = (windowKey: string, patch: (current: PastWindowState) => PastWindowState) =>
    set((s) => ({
      pastWindows: {
        ...s.pastWindows,
        [windowKey]: patch(pastWindowOf(s.pastWindows, windowKey)),
      },
    }));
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
    followPastDay: true,
    pastWindows: {},
    setSort: (sort) => set({ sort }),
    toggleColumn: (column, autoShown) => set((s) => toggledColumn(s, column, autoShown)),
    resetColumns: () => set({ extraColumns: [], hiddenAutoColumns: [], showBars: true }),
    setShowBars: (showBars) => set({ showBars }),
    setFollowMinutePeriod: (followMinutePeriod) => set({ followMinutePeriod }),
    setFollowPastDay: (followPastDay) => set({ followPastDay }),
    setWindowMode: (windowKey, mode) => updatePastWindow(windowKey, (current) => (current.mode === mode ? current : { ...current, mode })),
    setPastRange: (windowKey, range) => updatePastWindow(windowKey, (current) => ({ ...current, range })),
    setPastSort: (windowKey, sort) => updatePastWindow(windowKey, (current) => ({ ...current, sort })),
    setPastSelected: (windowKey, selected) => updatePastWindow(windowKey, (current) => ({ ...current, selected })),
    clearPastRun: (windowKey) => {
      abortPastRequest(windowKey);
      updatePastWindow(windowKey, (current) => ({ ...current, run: { kind: "idle" }, selected: null }));
    },
    runHistory: async (windowKey, req) => {
      const shelf = useCustomIndicators.getState();
      if (screenHold(req.screen, shelf)) return;
      abortPastRequest(windowKey);
      const controller = new AbortController();
      pastControllers.set(windowKey, controller);
      const snapshot = structuredClone(req.screen);
      const sort = req.sort ?? pastWindowOf(get().pastWindows, windowKey).sort;
      const searched: PastSearch = { screen: snapshot, stamp: codeStamp(snapshot, shelf), from: req.from, to: req.to, sort };
      const previous = pastWindowOf(get().pastWindows, windowKey).run;
      const shown = previous.kind !== "idle" && previous.stamp === searched.stamp ? pastShownOf(previous) : null;
      const pending: PastRun = { ...searched, kind: "running", shown };
      updatePastWindow(windowKey, (current) => ({ ...current, run: pending }));
      try {
        const result = await runScreenHistory({ ...req, screen: snapshot, sort }, controller.signal);
        if (pastWindowOf(get().pastWindows, windowKey).run !== pending) return;
        pastControllers.delete(windowKey);
        updatePastWindow(windowKey, (current) => ({
          ...current,
          run: { ...searched, kind: "done", result },
          selected: null,
        }));
      } catch (e) {
        if (controller.signal.aborted) return;
        if (pastWindowOf(get().pastWindows, windowKey).run !== pending) return;
        pastControllers.delete(windowKey);
        if (e instanceof ScreenerHistoryRefusedError) {
          updatePastWindow(windowKey, (current) => ({
            ...current,
            run: { ...searched, kind: "refused", shown, message: e.message, refused: e.refused },
          }));
          return;
        }
        updatePastWindow(windowKey, (current) => ({
          ...current,
          run: { ...searched, kind: "failed", shown, error: asApiError(e) },
        }));
      }
    },
    cancelAutoRerun: () => set((s) => (s.autoRerunScreenId === null && s.autoRerunTarget === null ? s : { autoRerunScreenId: null, autoRerunTarget: null })),
    beginLivePoll: (screen) => {
      const snapshot = structuredClone(screen);
      const key = screenKey(snapshot);
      set((s) => {
        const existing = matching(s.runs[snapshot.id], key);
        if (existing?.kind === "done") return s;
        if (existing?.kind === "failed") return { autoRerunScreenId: null, autoRerunTarget: null };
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
        runs: { ...s.runs, [snapshot.id]: { kind: "done", screen: snapshot, key, result } },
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
      if (screenHold(screen, useCustomIndicators.getState())) return;
      const snapshot = structuredClone(screen);
      const key = screenKey(snapshot);
      const pending: ScreenRun = { kind: "running", screen: snapshot, key, shown: completedRun(matching(get().runs[snapshot.id], key)) };
      set((s) => ({ runs: { ...s.runs, [snapshot.id]: pending }, autoRerunScreenId: null, autoRerunTarget: null }));
      try {
        const result = await runScreen(snapshot);
        if (get().runs[snapshot.id] === pending) record({ kind: "done", screen: snapshot, key, result });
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
