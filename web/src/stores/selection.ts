import { create } from "zustand";
import type { MaMethod } from "../api/generated/MaMethod";
import type { SymbolCode } from "../api/generated/SymbolCode";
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
export type IndicatorWindowTab = "indicators" | "settings";
export interface IndicatorWindowState {
  cellId: WindowId;
  tab: IndicatorWindowTab;
  section: AddSection;
  focusNonce: number;
}
export type HotkeySheetGroup = "anywhere" | "chart" | "drawing" | "window" | "list" | "order" | "replay" | "strategy" | "similar";
export type Dialog =
  | { kind: "search"; purpose: SearchPurpose }
  | { kind: "search"; purpose: "tape-cell"; target: TapeCellTarget }
  | { kind: "screen"; window: WindowId | null }
  | { kind: "hotkey-sheet"; group?: HotkeySheetGroup }
  | { kind: "system-settings"; place: SettingsPlace };
export type SearchDialogState = Extract<Dialog, { kind: "search" }>;
export type LegendTarget =
  | { readonly kind: "value"; readonly indicatorId: string; readonly field: string }
  | { readonly kind: "name"; readonly indicatorId: string }
  | { readonly kind: "group"; readonly method: MaMethod };
export type ChartPop =
  | { kind: "indicator"; cellId: WindowId; indicatorId: string; field: string | null; anchor: HTMLElement }
  | { kind: "legend"; cellId: WindowId; target: LegendTarget };

interface SelectionState {
  activeCell: WindowId;
  hoveredCell: WindowId | null;
  dialog: null | Dialog;
  chartPop: ChartPop | null;
  indicatorWindow: IndicatorWindowState | null;
  indicatorWindowTab: IndicatorWindowTab;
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
  openIndicatorWindow(cellId: WindowId, tab?: IndicatorWindowTab, section?: AddSection): void;
  showIndicatorWindow(tab: IndicatorWindowTab, section?: AddSection): void;
  toggleIndicatorWindow(cellId: WindowId): void;
  closeIndicatorWindow(): void;
  openScreenEditor(window: WindowId | null): void;
  openHotkeySheet(group?: HotkeySheetGroup): void;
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
  indicatorWindow: null,
  indicatorWindowTab: "indicators",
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
  openChartPop: (chartPop) => set({ chartPop, indicatorWindow: null, activeCell: chartPop.cellId, hoveredCell: null }),
  closeChartPop: () => set((s) => (s.chartPop === null ? s : { chartPop: null })),
  openIndicatorWindow: (cellId, tab, section) => set((s) => {
    const open = s.indicatorWindow;
    const nextTab = tab ?? s.indicatorWindowTab;
    return {
      indicatorWindow: {
        cellId,
        tab: nextTab,
        section: section ?? (open?.cellId === cellId ? open.section : "indicators"),
        focusNonce: (open?.focusNonce ?? 0) + 1,
      },
      indicatorWindowTab: nextTab,
      chartPop: null,
      activeCell: cellId,
      hoveredCell: null,
    };
  }),
  showIndicatorWindow: (tab, section) => set((s) => (s.indicatorWindow === null
    ? s
    : { indicatorWindow: { ...s.indicatorWindow, tab, section: section ?? s.indicatorWindow.section }, indicatorWindowTab: tab })),
  toggleIndicatorWindow: (cellId) => {
    const state = useSelectionStore.getState();
    if (state.indicatorWindow?.cellId === cellId) state.closeIndicatorWindow();
    else state.openIndicatorWindow(cellId);
  },
  closeIndicatorWindow: () => set((s) => (s.indicatorWindow === null ? s : { indicatorWindow: null, hoveredCell: null })),
  openScreenEditor: (window) => set({ dialog: { kind: "screen", window } }),
  openHotkeySheet: (group) => set({ dialog: { kind: "hotkey-sheet", group } }),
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

export function runToastUndo(entry: ToastEntry): boolean {
  if (entry.undo?.available() !== true) return false;
  entry.undo.run();
  useSelectionStore.getState().clearToast(entry.id);
  return true;
}

export function runLatestToastUndo(): boolean {
  const entry = visibleToasts(useSelectionStore.getState()).findLast((toast) => toast.undo?.available() === true);
  return entry !== undefined && runToastUndo(entry);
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
  const { indicatorWindow, closeIndicatorWindow } = useSelectionStore.getState();
  if (indicatorWindow !== null && (state.layout.id !== previous.layout.id || !chartWindows(state.layout).some((c) => c.id === indicatorWindow.cellId))) closeIndicatorWindow();
  const { hoveredCell, clearHoveredCell } = useSelectionStore.getState();
  if (hoveredCell !== null && !chartWindows(state.layout).some((c) => c.id === hoveredCell)) clearHoveredCell();
});
