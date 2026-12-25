import { create } from "zustand";
import type { MaMethod } from "../api/generated/MaMethod";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { IndicatorKind } from "../chart/indicators/kinds";
import type { WindowId } from "../layout/kinds";
import type { SettingsPlace } from "../lib/settingsPlace";
import { onWindowTouch } from "./activeWindow";
import { type ChartWindowState, chartWindow, chartWindows, DEFAULT_LAYOUT, type EditableLayout, useLayoutStore } from "./layout";

export interface ToastUndo {
  available(): boolean;
  run(): void;
}

export type ToastTone = "info" | "success" | "warning" | "error";
export interface ToastOptions { tone?: ToastTone; undo?: ToastUndo }
export interface ToastEntry { id: number; text: string; tone: ToastTone; undo?: ToastUndo }
export const MAX_TOASTS = 3;
export const TOAST_MS = 6000;

const isUndo = (value: ToastUndo | ToastOptions): value is ToastUndo => "run" in value;

export type SearchPurpose = "open" | "watch" | "page";
export interface TapeCellTarget { windowId: WindowId; index: number }
export interface PutTarget { listId: string; groupId: string; before?: SymbolCode; above?: string }
export type AddSection = "indicators" | "compare";
export type ChartSettingsPanelTab = "indicators" | "settings";
export type ChartSettingsPanelEntry = "panel" | "legend";
export type ChartSettingsPanelDetail = { kind: IndicatorKind; indicatorId: string; field: string | null };
export type ChartSettingsPanelDetailOptions = { fromLegend?: boolean; returnFocus?: HTMLElement | null };
export type ChartSettingsPanelState = {
  tab: ChartSettingsPanelTab;
  addSection: AddSection;
  focusNonce: number;
  detail: ChartSettingsPanelDetail | null;
  entry: ChartSettingsPanelEntry;
  returnFocus: HTMLElement | null;
};
export type Dialog =
  | { kind: "search"; purpose: SearchPurpose }
  | { kind: "search"; purpose: "tape-cell"; target: TapeCellTarget }
  | { kind: "screen"; window: WindowId | null }
  | { kind: "hotkey-sheet" }
  | { kind: "system-settings"; place: SettingsPlace };
export type SearchDialogState = Extract<Dialog, { kind: "search" }>;
export type LegendTarget =
  | { readonly kind: "value"; readonly indicatorId: string; readonly field: string }
  | { readonly kind: "name"; readonly indicatorId: string }
  | { readonly kind: "group"; readonly method: MaMethod };
export type ChartPop =
  | { kind: "indicator"; cellId: WindowId; indicatorId: string; field: string | null; anchor: HTMLElement }
  | { kind: "add"; cellId: WindowId; section: AddSection; anchor: HTMLElement }
  | { kind: "settings"; cellId: WindowId; anchor: HTMLElement }
  | { kind: "legend"; cellId: WindowId; target: LegendTarget };

interface SelectionState {
  activeCell: WindowId;
  hoveredCell: WindowId | null;
  dialog: null | Dialog;
  chartPop: ChartPop | null;
  chartSettingsPanelTab: ChartSettingsPanelTab;
  chartSettingsPanels: Readonly<Partial<Record<WindowId, ChartSettingsPanelState>>>;
  toast: ToastEntry | null;
  toasts: readonly ToastEntry[];
  putTarget: PutTarget | null;
  setActiveCell(cellId: WindowId): void;
  setHoveredCell(cellId: WindowId): void;
  clearHoveredCell(cellId?: WindowId): void;
  openSearch(purpose?: SearchPurpose, putTarget?: PutTarget): void;
  openTapeCellSearch(target: TapeCellTarget): void;
  setTapeCellSearchTarget(index: number): void;
  setPutTarget(putTarget: PutTarget | null): void;
  openChartPop(pop: ChartPop): void;
  closeChartPop(): void;
  toggleChartSettingsPanel(cellId: WindowId, tab?: ChartSettingsPanelTab): void;
  openChartSettingsPanel(cellId: WindowId, tab: ChartSettingsPanelTab, addSection?: AddSection): void;
  openChartSettingsPanelDetail(cellId: WindowId, detail: ChartSettingsPanelDetail, options?: ChartSettingsPanelDetailOptions): void;
  closeChartSettingsPanelDetail(cellId: WindowId, refocus?: boolean): void;
  setChartSettingsPanelAddSection(cellId: WindowId, section: AddSection): void;
  closeChartSettingsPanel(cellId: WindowId): void;
  openScreenEditor(window: WindowId | null): void;
  openHotkeySheet(): void;
  openSystemSettings(place: SettingsPlace): void;
  closeDialog(): void;
  showToast(text: string, options?: ToastUndo | ToastOptions): void;
  clearToast(id: number): void;
  clearToasts(): void;
}

let toastId = 0;

export const useSelectionStore = create<SelectionState>()((set) => ({
  activeCell: chartWindows(DEFAULT_LAYOUT)[0]!.id,
  hoveredCell: null,
  dialog: null,
  chartPop: null,
  chartSettingsPanelTab: "indicators",
  chartSettingsPanels: {},
  toast: null,
  toasts: [],
  putTarget: null,
  setActiveCell: (activeCell) => set((s) => (s.activeCell === activeCell && s.hoveredCell === null ? s : { activeCell, hoveredCell: null })),
  setHoveredCell: (cellId) => set((s) => {
    const hoveredCell = cellId === s.activeCell ? null : cellId;
    return s.hoveredCell === hoveredCell ? s : { hoveredCell };
  }),
  clearHoveredCell: (cellId) => set((s) => (
    s.hoveredCell !== null && (cellId === undefined || s.hoveredCell === cellId) ? { hoveredCell: null } : s
  )),
  openSearch: (purpose = "open", putTarget) => set({ dialog: { kind: "search", purpose }, ...(putTarget ? { putTarget } : {}) }),
  openTapeCellSearch: (target) => set({ dialog: { kind: "search", purpose: "tape-cell", target } }),
  setTapeCellSearchTarget: (index) => set((s) => (s.dialog?.kind === "search" && s.dialog.purpose === "tape-cell" ? { dialog: { ...s.dialog, target: { ...s.dialog.target, index } } } : s)),
  setPutTarget: (putTarget) => set({ putTarget }),
  openChartPop: (chartPop) => set({ chartPop, activeCell: chartPop.cellId, hoveredCell: null }),
  closeChartPop: () => set((s) => (s.chartPop === null ? s : { chartPop: null })),
  toggleChartSettingsPanel: (cellId, tab) => set((s) => {
    const existing = s.chartSettingsPanels[cellId];
    if (existing !== undefined) {
      const next = { ...s.chartSettingsPanels };
      delete next[cellId];
      return { chartSettingsPanels: next, hoveredCell: null };
    }
    const clearPop = s.chartPop !== null && s.chartPop.cellId === cellId && s.chartPop.kind !== "indicator";
    return {
      chartSettingsPanels: {
        ...s.chartSettingsPanels,
        [cellId]: { tab: tab ?? s.chartSettingsPanelTab, addSection: "indicators", focusNonce: 1, detail: null, entry: "panel", returnFocus: null },
      },
      activeCell: cellId,
      hoveredCell: null,
      ...(clearPop ? { chartPop: null } : {}),
    };
  }),
  openChartSettingsPanel: (cellId, tab, addSection) => set((s) => {
    const prev = s.chartSettingsPanels[cellId];
    const nextSection = addSection ?? prev?.addSection ?? "indicators";
    const clearPop = s.chartPop !== null && s.chartPop.cellId === cellId && s.chartPop.kind !== "indicator";
    return {
      chartSettingsPanelTab: tab,
      chartSettingsPanels: {
        ...s.chartSettingsPanels,
        [cellId]: {
          tab,
          addSection: nextSection,
          focusNonce: (prev?.focusNonce ?? 0) + 1,
          detail: null,
          entry: "panel",
          returnFocus: null,
        },
      },
      activeCell: cellId,
      hoveredCell: null,
      ...(clearPop ? { chartPop: null } : {}),
    };
  }),
  openChartSettingsPanelDetail: (cellId, detail, options) => set((s) => {
    const prev = s.chartSettingsPanels[cellId];
    const entry: ChartSettingsPanelEntry = prev ? prev.entry : options?.fromLegend ? "legend" : "panel";
    const returnFocus = entry === "legend" ? (options?.returnFocus ?? prev?.returnFocus ?? null) : null;
    const clearPop = s.chartPop !== null && s.chartPop.cellId === cellId
      && (s.chartPop.kind !== "indicator" || s.chartPop.indicatorId === detail.indicatorId);
    return {
      chartSettingsPanels: {
        ...s.chartSettingsPanels,
        [cellId]: {
          tab: "indicators",
          addSection: "indicators",
          focusNonce: prev?.focusNonce ?? 0,
          detail,
          entry,
          returnFocus,
        },
      },
      activeCell: cellId,
      hoveredCell: null,
      ...(clearPop ? { chartPop: null } : {}),
    };
  }),
  closeChartSettingsPanelDetail: (cellId, refocus = false) => set((s) => {
    const prev = s.chartSettingsPanels[cellId];
    if (!prev || prev.detail === null) return s;
    return {
      chartSettingsPanels: {
        ...s.chartSettingsPanels,
        [cellId]: {
          ...prev,
          detail: null,
          entry: "panel",
          returnFocus: null,
          focusNonce: refocus ? prev.focusNonce + 1 : prev.focusNonce,
        },
      },
    };
  }),
  setChartSettingsPanelAddSection: (cellId, addSection) => set((s) => {
    const prev = s.chartSettingsPanels[cellId];
    if (!prev || (prev.addSection === addSection && prev.detail === null)) return s;
    return {
      chartSettingsPanels: {
        ...s.chartSettingsPanels,
        [cellId]: { ...prev, addSection, detail: null, entry: "panel", returnFocus: null },
      },
    };
  }),
  closeChartSettingsPanel: (cellId) => set((s) => {
    if (s.chartSettingsPanels[cellId] === undefined) return s;
    const next = { ...s.chartSettingsPanels };
    delete next[cellId];
    return { chartSettingsPanels: next, hoveredCell: null };
  }),
  openScreenEditor: (window) => set({ dialog: { kind: "screen", window } }),
  openHotkeySheet: () => set({ dialog: { kind: "hotkey-sheet" } }),
  openSystemSettings: (place) => set({ dialog: { kind: "system-settings", place } }),
  closeDialog: () => set({ dialog: null }),
  showToast: (text, options = {}) => {
    const { tone = "info", undo }: ToastOptions = isUndo(options) ? { undo: options } : options;
    const entry: ToastEntry = { id: ++toastId, text, tone, undo };
    set((s) => toastState(keepNewest([...visibleToasts(s).filter((toast) => toast.text !== text || toast.tone !== tone), entry])));
    setTimeout(() => useSelectionStore.getState().clearToast(entry.id), TOAST_MS);
  },
  clearToast: (id) => set((s) => (visibleToasts(s).some((toast) => toast.id === id) ? toastState(visibleToasts(s).filter((toast) => toast.id !== id)) : s)),
  clearToasts: () => set(toastState([])),
}));

function keepNewest(toasts: readonly ToastEntry[]): readonly ToastEntry[] {
  const kept = [...toasts];
  while (kept.length > MAX_TOASTS) {
    const evicted = kept.slice(0, -1).findIndex((toast) => toast.tone !== "error");
    kept.splice(evicted < 0 ? 0 : evicted, 1);
  }
  return kept;
}

function toastState(toasts: readonly ToastEntry[]): Pick<SelectionState, "toast" | "toasts"> {
  return { toasts, toast: toasts.at(-1) ?? null };
}

const NO_TOASTS: readonly ToastEntry[] = [];

export function visibleToasts(state: Pick<SelectionState, "toast" | "toasts">): readonly ToastEntry[] {
  return state.toast === null ? NO_TOASTS : state.toasts;
}

export function runLatestToastUndo(): boolean {
  const state = useSelectionStore.getState();
  const entry = visibleToasts(state).findLast((toast) => toast.undo?.available() === true);
  if (entry?.undo === undefined) return false;
  entry.undo.run();
  state.clearToast(entry.id);
  return true;
}

export function periodTargetChart(
  layout: EditableLayout,
  selection: Pick<SelectionState, "activeCell" | "hoveredCell">,
): ChartWindowState {
  if (selection.hoveredCell !== null) {
    const hovered = chartWindows(layout).find((c) => c.id === selection.hoveredCell);
    if (hovered) return hovered;
  }
  return chartWindow(layout, selection.activeCell);
}

export function periodTargetCellId(
  layout: EditableLayout,
  selection: Pick<SelectionState, "activeCell" | "hoveredCell">,
): WindowId {
  return periodTargetChart(layout, selection).id;
}

onWindowTouch((id) => {
  const { hoveredCell, clearHoveredCell } = useSelectionStore.getState();
  if (hoveredCell !== null && hoveredCell !== id) clearHoveredCell();
});

useLayoutStore.subscribe((state, previous) => {
  if (state.layout.windows === previous.layout.windows) return;
  const { hoveredCell, clearHoveredCell } = useSelectionStore.getState();
  if (hoveredCell !== null && !chartWindows(state.layout).some((c) => c.id === hoveredCell)) clearHoveredCell();
});
