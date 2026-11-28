import { type ChartSettings, type PeriodProfile, periodProfileOf } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";

export const SETTINGS_HISTORY_LIMIT = 50;
export const SETTINGS_COALESCE_MS = 700;

interface Marks { readonly steps: number; readonly drawings: ReadonlyMap<WindowId, number> }
interface Entry {
  readonly cellId: WindowId;
  readonly profile: PeriodProfile;
  readonly before: ChartSettings;
  after: ChartSettings;
  at: number;
  readonly marks: Marks;
}

export type UndoScope = { kind: "chart"; cellId: WindowId } | { kind: "workspace" } | { kind: "open" };

const past: Entry[] = [];
const future: Entry[] = [];
const drawingDepths = new Map<WindowId, () => number>();
let applying = false;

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
}

export function recordSettingsChange(cellId: WindowId, profile: PeriodProfile, before: ChartSettings, after: ChartSettings, now: number): void {
  future.length = 0;
  const top = past.at(-1);
  if (top && top.cellId === cellId && top.profile === profile && now - top.at < SETTINGS_COALESCE_MS) {
    top.after = after;
    top.at = now;
    return;
  }
  past.push({ cellId, profile, before, after, at: now, marks: marksNow() });
  if (past.length > SETTINGS_HISTORY_LIMIT) past.shift();
}

function newerElsewhere(entry: Entry, scope: UndoScope): boolean {
  if (scope.kind === "open") return false;
  if (scope.kind === "workspace") return useLayoutStore.getState().steps.length > entry.marks.steps;
  const depth = drawingDepths.get(scope.cellId)?.() ?? 0;
  return depth > (entry.marks.drawings.get(scope.cellId) ?? 0);
}

function apply(cellId: WindowId, profile: PeriodProfile, settings: ChartSettings): "applied" | "missing" | "mismatch" {
  const store = useLayoutStore.getState();
  const target = chartWindows(store.layout).find((cell) => cell.id === cellId);
  if (!target) return "missing";
  if (periodProfileOf(target.period) !== profile) return "mismatch";
  applying = true;
  try { store.setChartSettings(cellId, settings); } finally { applying = false; }
  return "applied";
}

export function undoChartSettings(scope: UndoScope, redo = false): boolean {
  const from = redo ? future : past;
  const entry = from.at(-1);
  if (!entry || (!redo && newerElsewhere(entry, scope))) return false;
  const outcome = apply(entry.cellId, entry.profile, redo ? entry.after : entry.before);
  if (outcome === "mismatch") return false;
  from.pop();
  if (outcome === "missing") return true;
  (redo ? past : future).push({ ...entry, at: 0, marks: redo ? marksNow() : entry.marks });
  useSelectionStore.getState().showToast(redo ? "지표·차트 설정 변경을 다시 했습니다" : "지표·차트 설정 변경을 되돌렸습니다");
  return true;
}

export function watchChartSettings(now: () => number = () => performance.now()): () => void {
  return useLayoutStore.subscribe((state, prev) => {
    if (state.layout === prev.layout) return;
    if (state.session !== prev.session || state.layout.id !== prev.layout.id) return clearSettingsHistory();
    if (applying) return;
    const before = new Map(chartWindows(prev.layout).map((cell) => [cell.id, cell]));
    for (const cell of chartWindows(state.layout)) {
      const old = before.get(cell.id);
      if (old !== undefined && old.period === cell.period && old.chartSettings !== cell.chartSettings) {
        recordSettingsChange(cell.id, periodProfileOf(cell.period), old.chartSettings, cell.chartSettings, now());
      }
    }
  });
}

export const isUndoKey = (event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): "undo" | "redo" | null => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.code === "KeyZ") return event.shiftKey ? "redo" : "undo";
  return event.code === "KeyY" && !event.shiftKey ? "redo" : null;
};
