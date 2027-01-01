import type { Period } from "../api/generated/Period";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { DAY_LEVEL_KEYS, sameDayLevels, type DayLevelColor, type DayLevelKey } from "./dayLevels";
import { sameSign } from "./indicators/signLook";
import { samePriceLine } from "./priceLine";
import {
  applyPeriodSettings,
  extractPeriodSettings,
  type IndicatorConfig,
  type PeriodChartSettings,
  type PeriodProfile,
  periodProfileOf,
  sameJsonValue,
  samePeriodSettings,
} from "./settings";

type IndicatorColor = IndicatorConfig["style"]["colors"][number];
import type { WindowId } from "../layout/kinds";
import { chartWindows, useLayoutStore } from "../stores/layout";
import { useSelectionStore } from "../stores/selection";

export const SETTINGS_HISTORY_LIMIT = 50;
export const SETTINGS_COALESCE_MS = 700;

interface Marks { readonly steps: number; readonly drawings: ReadonlyMap<WindowId, number> }

type PeriodEntry = {
  readonly kind: "period";
  readonly cellId: WindowId;
  readonly profile: PeriodProfile;
  readonly before: PeriodChartSettings;
  after: PeriodChartSettings;
  at: number;
  readonly marks: Marks;
};

type CompareEntry = {
  readonly kind: "compare";
  readonly cellId: WindowId;
  readonly before: readonly SymbolCode[];
  after: readonly SymbolCode[];
  at: number;
  readonly marks: Marks;
};

type OhlcChangeEntry = {
  readonly kind: "ohlcChange";
  readonly cellId: WindowId;
  readonly before: boolean;
  after: boolean;
  at: number;
  readonly marks: Marks;
};

type Entry = PeriodEntry | CompareEntry | OhlcChangeEntry;

export type UndoScope = { kind: "chart"; cellId: WindowId } | { kind: "workspace" } | { kind: "open" };

type TransactionTarget =
  | {
      readonly kind: "indicator";
      readonly cellId: WindowId;
      readonly period: Period;
      readonly profile: PeriodProfile;
      readonly indicatorId: string;
      readonly beforeColors: readonly IndicatorColor[];
    }
  | {
      readonly kind: "dayLevel";
      readonly cellId: WindowId;
      readonly period: Period;
      readonly profile: PeriodProfile;
      readonly key: DayLevelKey;
      readonly beforeColor: DayLevelColor;
    }
  | {
      readonly kind: PriceLineKey;
      readonly cellId: WindowId;
      readonly period: Period;
      readonly profile: PeriodProfile;
      readonly beforeColor: DayLevelColor;
    };

type PriceLineKey = "priceLine" | "averageLine";

const PRICE_LINE_KEYS = ["priceLine", "averageLine"] as const satisfies readonly PriceLineKey[];

const isPriceLineKey = (kind: string): kind is PriceLineKey => (PRICE_LINE_KEYS as readonly string[]).includes(kind);

const isPriceLineTarget = <T extends { readonly kind: string }>(target: T): target is Extract<T, { readonly kind: PriceLineKey }> => isPriceLineKey(target.kind);

interface TransactionState {
  readonly session: number;
  readonly layoutId: string;
  target: TransactionTarget | null;
  settled: "commit" | "cancel" | null;
  done: boolean;
}

export interface SettingsTransaction {
  settle(mode: "commit" | "cancel"): void;
  flush(): void;
}

const past: Entry[] = [];
const future: Entry[] = [];
const drawingDepths = new Map<WindowId, () => number>();
const activeTransactions = new Set<TransactionState>();
const settledTransactions = new Set<TransactionState>();
let applying = false;
let clockNow: () => number = () => performance.now();

type SingleColorDiff =
  | { readonly kind: PriceLineKey; readonly beforeColor: DayLevelColor }
  | { readonly kind: "indicator"; readonly indicatorId: string; readonly beforeColors: readonly IndicatorColor[] }
  | { readonly kind: "dayLevel"; readonly key: DayLevelKey; readonly beforeColor: DayLevelColor };

function singleDayLevelColorDiff(
  a: PeriodChartSettings,
  b: PeriodChartSettings,
): { readonly kind: "dayLevel"; readonly key: DayLevelKey; readonly beforeColor: DayLevelColor } | null {
  if (
    a.dayLevels.showAxisLabels !== b.dayLevels.showAxisLabels
    || a.dayLevels.fitToScale !== b.dayLevels.fitToScale
    || !sameJsonValue(a.indicators, b.indicators)
  ) {
    return null;
  }
  let diff: { readonly kind: "dayLevel"; readonly key: DayLevelKey; readonly beforeColor: DayLevelColor } | null = null;
  for (const key of DAY_LEVEL_KEYS) {
    const lineA = a.dayLevels.lines[key];
    const lineB = b.dayLevels.lines[key];
    if (lineA === lineB) continue;
    if (lineA.on !== lineB.on || lineA.width !== lineB.width || lineA.dash !== lineB.dash) return null;
    if (lineA.color !== lineB.color) {
      if (diff !== null) return null;
      diff = { kind: "dayLevel", key, beforeColor: lineA.color };
    }
  }
  return diff;
}

function singleColorDiff(
  a: PeriodChartSettings,
  b: PeriodChartSettings,
): SingleColorDiff | null {
  if (
    a.style !== b.style
    || a.scale !== b.scale
    || a.visibleBars !== b.visibleBars
    || a.rightOffset !== b.rightOffset
    || a.showExtremes !== b.showExtremes
    || a.showLegend !== b.showLegend
    || a.extremeBasis !== b.extremeBasis
    || a.showDaySeparators !== b.showDaySeparators
    || a.showHorzGrid !== b.showHorzGrid
    || a.showVertGrid !== b.showVertGrid
    || a.regularHoursOnly !== b.regularHoursOnly
    || a.candlesOnTop !== b.candlesOnTop
    || a.scalePriceOnly !== b.scalePriceOnly
    || a.showOwnTrades !== b.showOwnTrades
    || a.showBarCountdown !== b.showBarCountdown
    || !sameSign(a.candleColors, b.candleColors)
    || !sameJsonValue(a.panels, b.panels)
  ) {
    return null;
  }
  const [changedLine, otherChangedLine] = PRICE_LINE_KEYS.filter((key) => !samePriceLine(a[key], b[key]));
  if (changedLine !== undefined) {
    const onlyColor = otherChangedLine === undefined
      && samePriceLine({ ...a[changedLine], color: b[changedLine].color }, b[changedLine])
      && sameDayLevels(a.dayLevels, b.dayLevels)
      && sameJsonValue(a.indicators, b.indicators);
    return onlyColor ? { kind: changedLine, beforeColor: a[changedLine].color } : null;
  }
  if (!sameDayLevels(a.dayLevels, b.dayLevels)) {
    return singleDayLevelColorDiff(a, b);
  }
  if (a.indicators.length !== b.indicators.length) return null;
  let diff: { readonly kind: "indicator"; readonly indicatorId: string; readonly beforeColors: readonly IndicatorColor[] } | null = null;
  for (let i = 0; i < a.indicators.length; i += 1) {
    const indA = a.indicators[i]!;
    const indB = b.indicators[i]!;
    if (indA === indB) continue;
    if (
      indA.id !== indB.id
      || indA.panel !== indB.panel
      || indA.visible !== indB.visible
      || !sameJsonValue(indA.spec, indB.spec)
      || indA.style.width !== indB.style.width
      || !sameJsonValue({ ...indA.style, colors: [] }, { ...indB.style, colors: [] })
    ) {
      return null;
    }
    if (!sameJsonValue(indA.style.colors, indB.style.colors)) {
      if (diff !== null) return null;
      diff = { kind: "indicator", indicatorId: indA.id, beforeColors: [...indA.style.colors] };
    }
  }
  return diff;
}

function replaceIndicatorColors(
  period: PeriodChartSettings,
  indicatorId: string,
  colors: readonly IndicatorColor[],
): PeriodChartSettings {
  return {
    ...period,
    indicators: period.indicators.map((ind) =>
      ind.id === indicatorId ? { ...ind, style: { ...ind.style, colors: [...colors] } } : ind,
    ),
  };
}

function replaceDayLevelColor(
  period: PeriodChartSettings,
  key: DayLevelKey,
  color: DayLevelColor,
): PeriodChartSettings {
  const current = period.dayLevels.lines[key];
  if (current.color === color) return period;
  return {
    ...period,
    dayLevels: {
      ...period.dayLevels,
      lines: { ...period.dayLevels.lines, [key]: { ...current, color } },
    },
  };
}

const replacePriceLineColor = (period: PeriodChartSettings, key: PriceLineKey, color: DayLevelColor): PeriodChartSettings =>
  period[key].color === color ? period : { ...period, [key]: { ...period[key], color } };

function normalizeAgainstActiveTransactions(cellId: WindowId, period: PeriodChartSettings): PeriodChartSettings {
  let normalized = period;
  for (const tx of activeTransactions) {
    if (tx.target === null || tx.target.cellId !== cellId) continue;
    if (tx.target.kind === "indicator") {
      normalized = replaceIndicatorColors(normalized, tx.target.indicatorId, tx.target.beforeColors);
    } else if (isPriceLineTarget(tx.target)) {
      normalized = replacePriceLineColor(normalized, tx.target.kind, tx.target.beforeColor);
    } else {
      normalized = replaceDayLevelColor(normalized, tx.target.key, tx.target.beforeColor);
    }
  }
  return normalized;
}

function sameTransactionSlot(target: TransactionTarget, cellId: WindowId, diff: SingleColorDiff): boolean {
  if (target.cellId !== cellId || target.kind !== diff.kind) return false;
  if (isPriceLineTarget(target)) return true;
  return target.kind === "indicator"
    ? diff.kind === "indicator" && target.indicatorId === diff.indicatorId
    : diff.kind === "dayLevel" && target.key === diff.key;
}

function claimColorTransaction(
  cellId: WindowId,
  period: Period,
  diff: SingleColorDiff,
): boolean {
  for (const tx of activeTransactions) {
    if (tx.target !== null && sameTransactionSlot(tx.target, cellId, diff)) {
      return true;
    }
  }
  for (const tx of activeTransactions) {
    if (tx.target === null) {
      tx.target = isPriceLineTarget(diff)
        ? { kind: diff.kind, cellId, period, profile: periodProfileOf(period), beforeColor: diff.beforeColor }
        : diff.kind === "indicator"
        ? {
            kind: "indicator",
            cellId,
            period,
            profile: periodProfileOf(period),
            indicatorId: diff.indicatorId,
            beforeColors: diff.beforeColors,
          }
        : {
            kind: "dayLevel",
            cellId,
            period,
            profile: periodProfileOf(period),
            key: diff.key,
            beforeColor: diff.beforeColor,
          };
      return true;
    }
  }
  return false;
}

function finalizeTransaction(tx: TransactionState): void {
  if (tx.done) return;
  tx.done = true;
  activeTransactions.delete(tx);
  settledTransactions.delete(tx);
  if (tx.settled !== "commit" || tx.target === null) return;
  const state = useLayoutStore.getState();
  if (state.session !== tx.session || state.layout.id !== tx.layoutId) return;
  const target = tx.target;
  const cell = chartWindows(state.layout).find((entry) => entry.id === target.cellId);
  if (cell === undefined || cell.period !== target.period) return;
  const currentPeriod = extractPeriodSettings(cell.chartSettings);
  if (target.kind === "indicator") {
    const indicator = cell.chartSettings.indicators.find((entry) => entry.id === target.indicatorId);
    if (indicator === undefined || sameJsonValue(target.beforeColors, indicator.style.colors)) return;
    const beforePeriod = replaceIndicatorColors(currentPeriod, target.indicatorId, target.beforeColors);
    recordPeriodChange(cell.id, target.profile, beforePeriod, currentPeriod, clockNow(), false);
    return;
  }
  if (isPriceLineTarget(target)) {
    if (cell.chartSettings[target.kind].color === target.beforeColor) return;
    recordPeriodChange(cell.id, target.profile, replacePriceLineColor(currentPeriod, target.kind, target.beforeColor), currentPeriod, clockNow(), false);
    return;
  }
  if (cell.chartSettings.dayLevels.lines[target.key].color === target.beforeColor) return;
  const beforePeriod = replaceDayLevelColor(currentPeriod, target.key, target.beforeColor);
  recordPeriodChange(cell.id, target.profile, beforePeriod, currentPeriod, clockNow(), false);
}

export function flushSettledSettingsTransactions(): void {
  for (const tx of [...settledTransactions]) {
    finalizeTransaction(tx);
  }
}

export function beginSettingsTransaction(): SettingsTransaction {
  flushSettledSettingsTransactions();
  const state = useLayoutStore.getState();
  const tx: TransactionState = {
    session: state.session,
    layoutId: state.layout.id,
    target: null,
    settled: null,
    done: false,
  };
  activeTransactions.add(tx);
  return {
    settle(mode) {
      if (tx.done) return;
      tx.settled = mode;
      settledTransactions.add(tx);
      queueMicrotask(() => finalizeTransaction(tx));
    },
    flush() {
      if (tx.done) return;
      if (tx.settled === null) tx.settled = "commit";
      finalizeTransaction(tx);
    },
  };
}

export function withoutSettingsHistory<T>(work: () => T): T {
  const prev = applying;
  applying = true;
  try {
    return work();
  } finally {
    applying = prev;
  }
}

export function registerDrawingDepth(cellId: WindowId, depth: () => number): () => void {
  drawingDepths.set(cellId, depth);
  return () => { if (drawingDepths.get(cellId) === depth) drawingDepths.delete(cellId); };
}

const marksNow = (): Marks => ({
  steps: useLayoutStore.getState().steps.length,
  drawings: new Map([...drawingDepths].map(([cellId, depth]) => [cellId, depth()])),
});

export function clearSettingsHistory(): void {
  past.length = 0;
  future.length = 0;
  for (const tx of activeTransactions) tx.done = true;
  activeTransactions.clear();
  settledTransactions.clear();
}

export function clearPeriodSettingsHistory(profile: PeriodProfile): void {
  const keep = (entry: Entry) => entry.kind !== "period" || entry.profile !== profile;
  const nextPast = past.filter(keep);
  const nextFuture = future.filter(keep);
  past.splice(0, past.length, ...nextPast);
  future.splice(0, future.length, ...nextFuture);
}

const sameCompare = (a: readonly SymbolCode[], b: readonly SymbolCode[]): boolean =>
  a.length === b.length && a.every((code, index) => code === b[index]);

function recordPeriodChange(cellId: WindowId, profile: PeriodProfile, before: PeriodChartSettings, after: PeriodChartSettings, now: number, coalesce = true): void {
  future.length = 0;
  const top = past.at(-1);
  if (coalesce && top && top.kind === "period" && top.cellId === cellId && top.profile === profile && now - top.at < SETTINGS_COALESCE_MS) {
    top.after = after;
    top.at = now;
    return;
  }
  past.push({ kind: "period", cellId, profile, before, after, at: coalesce ? now : 0, marks: marksNow() });
  if (past.length > SETTINGS_HISTORY_LIMIT) past.shift();
}

function recordCompareChange(cellId: WindowId, before: readonly SymbolCode[], after: readonly SymbolCode[], now: number, coalesce = true): void {
  future.length = 0;
  const top = past.at(-1);
  if (coalesce && top && top.kind === "compare" && top.cellId === cellId && now - top.at < SETTINGS_COALESCE_MS) {
    top.after = after;
    top.at = now;
    return;
  }
  past.push({ kind: "compare", cellId, before, after, at: coalesce ? now : 0, marks: marksNow() });
  if (past.length > SETTINGS_HISTORY_LIMIT) past.shift();
}

function recordOhlcChange(cellId: WindowId, before: boolean, after: boolean, now: number, coalesce = true): void {
  future.length = 0;
  const top = past.at(-1);
  if (coalesce && top && top.kind === "ohlcChange" && top.cellId === cellId && now - top.at < SETTINGS_COALESCE_MS) {
    top.after = after;
    top.at = now;
    return;
  }
  past.push({ kind: "ohlcChange", cellId, before, after, at: coalesce ? now : 0, marks: marksNow() });
  if (past.length > SETTINGS_HISTORY_LIMIT) past.shift();
}

function newerElsewhere(entry: Entry, scope: UndoScope): boolean {
  if (scope.kind === "open") return false;
  if (scope.kind === "workspace") return useLayoutStore.getState().steps.length > entry.marks.steps;
  const depth = drawingDepths.get(scope.cellId)?.() ?? 0;
  return depth > (entry.marks.drawings.get(scope.cellId) ?? 0);
}

function applyEntry(entry: Entry, redo: boolean): "applied" | "missing" | "mismatch" {
  const store = useLayoutStore.getState();
  const target = chartWindows(store.layout).find((cell) => cell.id === entry.cellId);
  if (!target) return "missing";
  if (entry.kind === "period") {
    if (periodProfileOf(target.period) !== entry.profile) return "mismatch";
    const next = applyPeriodSettings(target.chartSettings, redo ? entry.after : entry.before);
    withoutSettingsHistory(() => store.setChartSettings(entry.cellId, next));
    return "applied";
  }
  if (entry.kind === "ohlcChange") {
    const showOhlcChange = redo ? entry.after : entry.before;
    withoutSettingsHistory(() => store.setChartSettings(entry.cellId, { ...target.chartSettings, showOhlcChange }));
    return "applied";
  }
  const nextCompare = [...(redo ? entry.after : entry.before)];
  withoutSettingsHistory(() => store.setChartSettings(entry.cellId, { ...target.chartSettings, compare: nextCompare }));
  return "applied";
}

function sealLatestEntry(): void {
  const top = past.at(-1);
  if (top) top.at = Number.NEGATIVE_INFINITY;
}

export function asOneSettingsStep(change: () => void): void {
  flushSettledSettingsTransactions();
  sealLatestEntry();
  change();
  sealLatestEntry();
}

export function undoChartSettings(scope: UndoScope, redo = false): boolean {
  flushSettledSettingsTransactions();
  const from = redo ? future : past;
  for (let i = from.length - 1; i >= 0; i -= 1) {
    const entry = from[i]!;
    if (!redo && newerElsewhere(entry, scope)) return false;
    const outcome = applyEntry(entry, redo);
    if (outcome === "mismatch") continue;
    from.splice(i, 1);
    if (outcome === "missing") return true;
    (redo ? past : future).push({ ...entry, at: 0, marks: redo ? marksNow() : entry.marks });
    useSelectionStore.getState().showToast(redo ? "지표·차트 설정 변경을 다시 했습니다" : "지표·차트 설정 변경을 되돌렸습니다");
    return true;
  }
  return false;
}

export function watchChartSettings(now: () => number = () => performance.now()): () => void {
  clockNow = now;
  return useLayoutStore.subscribe((state, prev) => {
    if (state.layout === prev.layout) return;
    if (state.session !== prev.session || state.layout.id !== prev.layout.id) return clearSettingsHistory();
    if (applying) return;
    const before = new Map(chartWindows(prev.layout).map((cell) => [cell.id, cell]));
    for (const cell of chartWindows(state.layout)) {
      const old = before.get(cell.id);
      if (old === undefined || old.period !== cell.period || old.chartSettings === cell.chartSettings) continue;
      const oldPeriod = extractPeriodSettings(old.chartSettings);
      const nextPeriod = extractPeriodSettings(cell.chartSettings);
      if (!samePeriodSettings(oldPeriod, nextPeriod)) {
        const colorDiff = activeTransactions.size > 0 ? singleColorDiff(oldPeriod, nextPeriod) : null;
        if (colorDiff !== null && claimColorTransaction(cell.id, cell.period, colorDiff)) {
          continue;
        }
        const normalizedOld = activeTransactions.size > 0 ? normalizeAgainstActiveTransactions(cell.id, oldPeriod) : oldPeriod;
        const normalizedNext = activeTransactions.size > 0 ? normalizeAgainstActiveTransactions(cell.id, nextPeriod) : nextPeriod;
        if (!samePeriodSettings(normalizedOld, normalizedNext)) {
          recordPeriodChange(cell.id, periodProfileOf(cell.period), normalizedOld, normalizedNext, now());
        }
      }
      if (!sameCompare(old.chartSettings.compare, cell.chartSettings.compare)) {
        recordCompareChange(cell.id, old.chartSettings.compare, cell.chartSettings.compare, now());
      }
      if (old.chartSettings.showOhlcChange !== cell.chartSettings.showOhlcChange) {
        recordOhlcChange(cell.id, old.chartSettings.showOhlcChange, cell.chartSettings.showOhlcChange, now());
      }
    }
  });
}

export const isUndoKey = (event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): "undo" | "redo" | null => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.code === "KeyZ") return event.shiftKey ? "redo" : "undo";
  return event.code === "KeyY" && !event.shiftKey ? "redo" : null;
};
