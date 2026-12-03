import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DEFAULT_SORT, sortRows, type ResultSort } from "../../lib/screener";
import {
  DEFAULT_ENTRY_ALERT_PREFS,
  formatEntryAnnouncement,
  notifyScreenerEntries,
  type EntryAlertPrefs,
  type EntryAlertRuntime,
} from "./entryAlert";

export const DEFAULT_MAX_ENTERED_REFRESHES = 2;
export const DEFAULT_ENTERED_TTL_MS = 60_000;

export type ValueFlashDirection = "up" | "down";

export interface RowValueFlash {
  readonly close: ValueFlashDirection | null;
  readonly changeRate: ValueFlashDirection | null;
  readonly seq: number;
}

export type RowDiffStatus =
  | { readonly kind: "active" }
  | { readonly kind: "entered"; readonly enteredRevision: number; readonly enteredAt: number }
  | { readonly kind: "exited"; readonly exitedRevision: number; readonly exitedAt: number };

export interface TrackedResultRow {
  readonly row: ScreenerRow;
  readonly status: RowDiffStatus;
  readonly flash: RowValueFlash | null;
}

export interface ResultDiffState {
  readonly initialized: boolean;
  readonly scopeKey: string | null;
  readonly revision: number;
  readonly entries: ReadonlyMap<SymbolCode, TrackedResultRow>;
  readonly enteredCount: number;
  readonly exitedCount: number;
  readonly lastEnteredRows: readonly ScreenerRow[];
  readonly lastExitedCount: number;
}

export interface ApplyResultSnapshotOptions {
  readonly nowMs?: number;
  readonly scopeKey?: string | null;
  readonly maxEnteredRefreshes?: number;
  readonly enteredTtlMs?: number;
}

export interface OrderTrackedRowsOptions {
  readonly pinNewToTop?: boolean;
}

export interface ResultTableDiff {
  readonly entries: ReadonlyMap<SymbolCode, TrackedResultRow>;
  readonly enteredCount: number;
  readonly exitedCount: number;
  readonly announcement?: string;
  readonly showNewBadge?: boolean;
}

export function isDefaultResultSort(sort: ResultSort): boolean {
  return sort.key === DEFAULT_SORT.key && sort.descending === DEFAULT_SORT.descending;
}

export function createResultDiffState(scopeKey: string | null = null): ResultDiffState {
  return {
    initialized: false,
    scopeKey,
    revision: 0,
    entries: new Map(),
    enteredCount: 0,
    exitedCount: 0,
    lastEnteredRows: [],
    lastExitedCount: 0,
  };
}

function compareNumberFlash(previous: number | null, next: number | null): ValueFlashDirection | null {
  if (previous === null || next === null || previous === next) return null;
  return next > previous ? "up" : "down";
}

function computeRowFlash(previous: ScreenerRow, next: ScreenerRow, seq: number): RowValueFlash | null {
  const close = compareNumberFlash(previous.close, next.close);
  const changeRate = compareNumberFlash(previous.changeRate, next.changeRate);
  if (close === null && changeRate === null) return null;
  return { close, changeRate, seq };
}

function isEnteredFresh(
  status: Extract<RowDiffStatus, { kind: "entered" }>,
  currentRevision: number,
  nowMs: number,
  maxEnteredRefreshes: number,
  enteredTtlMs: number,
): boolean {
  return currentRevision - status.enteredRevision <= maxEnteredRefreshes && nowMs - status.enteredAt < enteredTtlMs;
}

export function applyResultSnapshot(
  state: ResultDiffState,
  rows: readonly ScreenerRow[],
  options: ApplyResultSnapshotOptions = {},
): ResultDiffState {
  const nowMs = options.nowMs ?? Date.now();
  const nextScopeKey = options.scopeKey === undefined ? state.scopeKey : options.scopeKey;
  const maxEnteredRefreshes = options.maxEnteredRefreshes ?? DEFAULT_MAX_ENTERED_REFRESHES;
  const enteredTtlMs = options.enteredTtlMs ?? DEFAULT_ENTERED_TTL_MS;

  if (!state.initialized || nextScopeKey !== state.scopeKey) {
    const entries = new Map<SymbolCode, TrackedResultRow>();
    for (const row of rows) {
      entries.set(row.symbol, { row, status: { kind: "active" }, flash: null });
    }
    return {
      initialized: true,
      scopeKey: nextScopeKey,
      revision: 0,
      entries,
      enteredCount: 0,
      exitedCount: 0,
      lastEnteredRows: [],
      lastExitedCount: 0,
    };
  }

  const nextRevision = state.revision + 1;
  const entries = new Map<SymbolCode, TrackedResultRow>();
  const incomingSymbols = new Set<SymbolCode>();
  const lastEnteredRows: ScreenerRow[] = [];
  let enteredCount = 0;
  let exitedCount = 0;
  let lastExitedCount = 0;

  for (const row of rows) {
    incomingSymbols.add(row.symbol);
    const previous = state.entries.get(row.symbol);
    if (previous === undefined) {
      const status: RowDiffStatus = { kind: "entered", enteredRevision: nextRevision, enteredAt: nowMs };
      entries.set(row.symbol, { row, status, flash: null });
      lastEnteredRows.push(row);
      enteredCount += 1;
      continue;
    }

    const flash = computeRowFlash(previous.row, row, nextRevision);
    if (previous.status.kind === "exited") {
      entries.set(row.symbol, { row, status: { kind: "active" }, flash });
      continue;
    }

    if (
      previous.status.kind === "entered" &&
      isEnteredFresh(previous.status, nextRevision, nowMs, maxEnteredRefreshes, enteredTtlMs)
    ) {
      entries.set(row.symbol, { row, status: previous.status, flash });
      enteredCount += 1;
      continue;
    }

    entries.set(row.symbol, { row, status: { kind: "active" }, flash });
  }

  for (const [symbol, previous] of state.entries) {
    if (incomingSymbols.has(symbol)) continue;
    if (previous.status.kind === "exited") {
      entries.set(symbol, previous.flash === null ? previous : { ...previous, flash: null });
    } else {
      lastExitedCount += 1;
      entries.set(symbol, {
        row: previous.row,
        status: { kind: "exited", exitedRevision: nextRevision, exitedAt: nowMs },
        flash: null,
      });
    }
    exitedCount += 1;
  }

  return {
    initialized: true,
    scopeKey: nextScopeKey,
    revision: nextRevision,
    entries,
    enteredCount,
    exitedCount,
    lastEnteredRows,
    lastExitedCount,
  };
}

export function purgeExited(state: ResultDiffState): ResultDiffState {
  if (state.exitedCount === 0) return state;
  const entries = new Map<SymbolCode, TrackedResultRow>();
  for (const [symbol, tracked] of state.entries) {
    if (tracked.status.kind !== "exited") {
      entries.set(symbol, tracked);
    }
  }
  return {
    ...state,
    entries,
    exitedCount: 0,
    lastExitedCount: 0,
  };
}

export function expireResultDiff(
  state: ResultDiffState,
  nowMs: number,
  enteredTtlMs: number = DEFAULT_ENTERED_TTL_MS,
): ResultDiffState {
  if (state.enteredCount === 0) return state;
  let changed = false;
  let enteredCount = 0;
  const entries = new Map<SymbolCode, TrackedResultRow>();

  for (const [symbol, tracked] of state.entries) {
    if (tracked.status.kind === "entered") {
      if (nowMs - tracked.status.enteredAt >= enteredTtlMs) {
        entries.set(symbol, { ...tracked, status: { kind: "active" } });
        changed = true;
      } else {
        entries.set(symbol, tracked);
        enteredCount += 1;
      }
    } else {
      entries.set(symbol, tracked);
    }
  }

  if (!changed) return state;
  return {
    ...state,
    entries,
    enteredCount,
  };
}

export function earliestEnteredExpiryMs(
  state: ResultDiffState,
  enteredTtlMs: number = DEFAULT_ENTERED_TTL_MS,
): number | null {
  if (state.enteredCount === 0) return null;
  let earliest = Number.POSITIVE_INFINITY;
  for (const tracked of state.entries.values()) {
    if (tracked.status.kind === "entered") {
      const expiresAt = tracked.status.enteredAt + enteredTtlMs;
      if (expiresAt < earliest) earliest = expiresAt;
    }
  }
  return Number.isFinite(earliest) ? earliest : null;
}

export function orderTrackedRows(
  entries: Iterable<TrackedResultRow>,
  sort: ResultSort,
  options: OrderTrackedRowsOptions = {},
): TrackedResultRow[] {
  const list = [...entries];
  if (list.length <= 1) return list;

  const bySymbol = new Map<SymbolCode, TrackedResultRow>();
  const rawRows: ScreenerRow[] = [];
  for (const item of list) {
    bySymbol.set(item.row.symbol, item);
    rawRows.push(item.row);
  }

  const baseOrdered = sortRows(rawRows, sort).map((row) => bySymbol.get(row.symbol)!);
  const pinNewToTop = options.pinNewToTop ?? isDefaultResultSort(sort);
  if (!pinNewToTop) return baseOrdered;

  const entered: TrackedResultRow[] = [];
  const rest: TrackedResultRow[] = [];
  for (const item of baseOrdered) {
    if (item.status.kind === "entered") entered.push(item);
    else rest.push(item);
  }

  entered.sort((a, b) => {
    if (a.status.kind !== "entered" || b.status.kind !== "entered") return 0;
    return b.status.enteredRevision - a.status.enteredRevision || b.status.enteredAt - a.status.enteredAt;
  });

  return [...entered, ...rest];
}

export interface UseResultDiffOptions {
  readonly scopeKey: string | null;
  readonly rows: readonly ScreenerRow[] | null;
  readonly sort: ResultSort;
  readonly pinNewToTop?: boolean;
  readonly screenId?: string;
  readonly screenName?: string;
  readonly alertPrefs?: EntryAlertPrefs;
  readonly alertRuntime?: EntryAlertRuntime;
  readonly maxEnteredRefreshes?: number;
  readonly enteredTtlMs?: number;
  readonly nowMs?: () => number;
}

export interface UseResultDiffResult extends ResultTableDiff {
  readonly rows: readonly ScreenerRow[];
  readonly trackedRows: readonly TrackedResultRow[];
  readonly lastEnteredCount: number;
  readonly lastExitedCount: number;
  readonly announcement: string;
  readonly showNewBadge: boolean;
  readonly purgeExited: () => void;
  readonly reset: () => void;
}

interface DiffSyncBox {
  readonly scopeKey: string | null;
  readonly appliedRows: readonly ScreenerRow[] | null;
  readonly state: ResultDiffState;
}

export function useResultDiff({
  scopeKey,
  rows,
  sort,
  pinNewToTop,
  screenId,
  screenName = "스크리너",
  alertPrefs = DEFAULT_ENTRY_ALERT_PREFS,
  alertRuntime,
  maxEnteredRefreshes = DEFAULT_MAX_ENTERED_REFRESHES,
  enteredTtlMs = DEFAULT_ENTERED_TTL_MS,
  nowMs = Date.now,
}: UseResultDiffOptions): UseResultDiffResult {
  const [box, setBox] = useState<DiffSyncBox>(() => ({
    scopeKey,
    appliedRows: rows,
    state:
      rows === null
        ? createResultDiffState(scopeKey)
        : applyResultSnapshot(createResultDiffState(scopeKey), rows, {
            nowMs: nowMs(),
            scopeKey,
            maxEnteredRefreshes,
            enteredTtlMs,
          }),
  }));

  let activeState = box.state;
  if (box.scopeKey !== scopeKey || box.appliedRows !== rows) {
    const nextState =
      rows === null
        ? createResultDiffState(scopeKey)
        : applyResultSnapshot(box.scopeKey === scopeKey ? box.state : createResultDiffState(scopeKey), rows, {
            nowMs: nowMs(),
            scopeKey,
            maxEnteredRefreshes,
            enteredTtlMs,
          });
    activeState = nextState;
    setBox({ scopeKey, appliedRows: rows, state: nextState });
  }

  const lastNotifiedRef = useRef<{ scopeKey: string | null; revision: number }>({
    scopeKey: activeState.scopeKey,
    revision: activeState.revision,
  });

  useEffect(() => {
    const previous = lastNotifiedRef.current;
    if (previous.scopeKey === activeState.scopeKey && previous.revision === activeState.revision) return;
    lastNotifiedRef.current = { scopeKey: activeState.scopeKey, revision: activeState.revision };
    if (activeState.lastEnteredRows.length === 0) return;
    notifyScreenerEntries({
      screenId,
      screenName,
      enteredRows: activeState.lastEnteredRows,
      prefs: alertPrefs,
      runtime: alertRuntime,
    });
  }, [activeState.scopeKey, activeState.revision, activeState.lastEnteredRows, screenId, screenName, alertPrefs, alertRuntime]);

  const earliestExpiry = earliestEnteredExpiryMs(activeState, enteredTtlMs);
  useEffect(() => {
    if (earliestExpiry === null) return;
    const delay = Math.max(0, earliestExpiry - nowMs());
    const timer = window.setTimeout(() => {
      setBox((current) => {
        const expired = expireResultDiff(current.state, nowMs(), enteredTtlMs);
        return expired === current.state ? current : { ...current, state: expired };
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [earliestExpiry, enteredTtlMs, nowMs]);

  const purgeExitedAction = useCallback(() => {
    setBox((current) => {
      const purged = purgeExited(current.state);
      return purged === current.state ? current : { ...current, state: purged };
    });
  }, []);

  const resetAction = useCallback(() => {
    setBox((current) => ({
      ...current,
      state: createResultDiffState(current.scopeKey),
    }));
  }, []);

  const trackedRows = useMemo(
    () => orderTrackedRows(activeState.entries.values(), sort, { pinNewToTop }),
    [activeState.entries, sort, pinNewToTop],
  );
  const displayRows = useMemo(() => trackedRows.map((item) => item.row), [trackedRows]);
  const announcement = useMemo(
    () => formatEntryAnnouncement(activeState.lastEnteredRows),
    [activeState.lastEnteredRows],
  );

  return {
    rows: displayRows,
    trackedRows,
    entries: activeState.entries,
    enteredCount: activeState.enteredCount,
    exitedCount: activeState.exitedCount,
    lastEnteredCount: activeState.lastEnteredRows.length,
    lastExitedCount: activeState.lastExitedCount,
    announcement,
    showNewBadge: alertPrefs.badge,
    purgeExited: purgeExitedAction,
    reset: resetAction,
  };
}
