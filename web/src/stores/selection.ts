import { create } from "zustand";
import type { IndicatorKind } from "../chart/indicators/kinds";
import type { WindowId } from "../layout/kinds";
import type { SystemMenuId } from "../lib/settingsMenus";
import { onWindowTouch } from "./activeWindow";
import { type ChartWindowState, chartWindow, chartWindows, DEFAULT_LAYOUT, type EditableLayout, useLayoutStore } from "./layout";
import { useUiStore } from "./ui";
import { activeWatchlist, useWatchlistStore } from "./watchlist";

export interface ToastUndo {
  available(): boolean;
  run(): void;
  subscribe(listener: () => void): () => void;
  shortcut?: string;
}

export type ToastTone = "info" | "success" | "warning" | "error";
export interface ToastOptions { tone?: ToastTone; undo?: ToastUndo }
export interface ToastEntry { id: number; text: string; tone: ToastTone; undo?: ToastUndo }
export const MAX_TOASTS = 3;

const isUndo = (value: ToastUndo | ToastOptions): value is ToastUndo => "run" in value;

export type SearchPurpose = "open" | "watch" | "page";
export interface TapeCellTarget { windowId: WindowId; index: number }
export interface PutTarget { listId: string; groupId: string }
export type AddSection = "indicators" | "compare";
export type ChartRightPanelTab = "indicators" | "settings";
export type ChartRightPanelEntry = "panel" | "legend";
export type ChartRightPanelDetail = { kind: IndicatorKind; indicatorId: string; field: string | null };
export type ChartRightPanelDetailOptions = { fromLegend?: boolean; returnFocus?: HTMLElement | null };
export type ChartRightPanelState = {
  tab: ChartRightPanelTab;
  addSection: AddSection;
  focusNonce: number;
  detail: ChartRightPanelDetail | null;
  entry: ChartRightPanelEntry;
  returnFocus: HTMLElement | null;
};
export type Dialog =
  | { kind: "search"; purpose: SearchPurpose }
  | { kind: "search"; purpose: "tape-cell"; target: TapeCellTarget }
  | { kind: "screen"; window: WindowId | null }
  | { kind: "hotkey-sheet" }
  | { kind: "system-settings"; menu: SystemMenuId | null };
export type SearchDialogState = Extract<Dialog, { kind: "search" }>;
export type ChartPop =
  | { kind: "indicator"; cellId: WindowId; indicatorId: string; field: string | null; anchor: HTMLElement }
  | { kind: "add"; cellId: WindowId; section: AddSection; anchor: HTMLElement }
  | { kind: "settings"; cellId: WindowId; anchor: HTMLElement };
export type PhoneShellTab = "home" | "watch" | "explore" | "alerts" | "me";

interface SelectionState {
  activeCell: WindowId;
  hoveredCell: WindowId | null;
  dialog: null | Dialog;
  systemSettingsMounted: boolean;
  chartPop: ChartPop | null;
  chartRightPanels: Readonly<Partial<Record<WindowId, ChartRightPanelState>>>;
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
  toggleChartRightPanel(cellId: WindowId, tab?: ChartRightPanelTab): void;
  openChartRightPanel(cellId: WindowId, tab: ChartRightPanelTab, addSection?: AddSection): void;
  openChartRightPanelDetail(cellId: WindowId, detail: ChartRightPanelDetail, options?: ChartRightPanelDetailOptions): void;
  closeChartRightPanelDetail(cellId: WindowId, refocus?: boolean): void;
  setChartRightPanelAddSection(cellId: WindowId, section: AddSection): void;
  closeChartRightPanel(cellId: WindowId): void;
  openScreenEditor(window: WindowId | null): void;
  openHotkeySheet(): void;
  openSystemSettings(menu: SystemMenuId | null): void;
  setSystemSettingsMounted(mounted: boolean): void;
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
  systemSettingsMounted: false,
  chartPop: null,
  chartRightPanels: {},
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
  toggleChartRightPanel: (cellId, tab = "indicators") => set((s) => {
    const existing = s.chartRightPanels[cellId];
    if (existing !== undefined) {
      const next = { ...s.chartRightPanels };
      delete next[cellId];
      return { chartRightPanels: next, hoveredCell: null };
    }
    const clearPop = s.chartPop !== null && s.chartPop.cellId === cellId && s.chartPop.kind !== "indicator";
    return {
      chartRightPanels: {
        ...s.chartRightPanels,
        [cellId]: { tab, addSection: "indicators", focusNonce: 1, detail: null, entry: "panel", returnFocus: null },
      },
      activeCell: cellId,
      hoveredCell: null,
      ...(clearPop ? { chartPop: null } : {}),
    };
  }),
  openChartRightPanel: (cellId, tab, addSection) => set((s) => {
    const prev = s.chartRightPanels[cellId];
    const nextSection = addSection ?? prev?.addSection ?? "indicators";
    const clearPop = s.chartPop !== null && s.chartPop.cellId === cellId && s.chartPop.kind !== "indicator";
    return {
      chartRightPanels: {
        ...s.chartRightPanels,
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
  openChartRightPanelDetail: (cellId, detail, options) => set((s) => {
    const prev = s.chartRightPanels[cellId];
    const entry: ChartRightPanelEntry = prev ? prev.entry : options?.fromLegend ? "legend" : "panel";
    const returnFocus = entry === "legend" ? (options?.returnFocus ?? prev?.returnFocus ?? null) : null;
    const clearPop = s.chartPop !== null && s.chartPop.cellId === cellId
      && (s.chartPop.kind !== "indicator" || s.chartPop.indicatorId === detail.indicatorId);
    return {
      chartRightPanels: {
        ...s.chartRightPanels,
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
  closeChartRightPanelDetail: (cellId, refocus = false) => set((s) => {
    const prev = s.chartRightPanels[cellId];
    if (!prev || prev.detail === null) return s;
    return {
      chartRightPanels: {
        ...s.chartRightPanels,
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
  setChartRightPanelAddSection: (cellId, addSection) => set((s) => {
    const prev = s.chartRightPanels[cellId];
    if (!prev || (prev.addSection === addSection && prev.detail === null)) return s;
    return {
      chartRightPanels: {
        ...s.chartRightPanels,
        [cellId]: { ...prev, addSection, detail: null, entry: "panel", returnFocus: null },
      },
    };
  }),
  closeChartRightPanel: (cellId) => set((s) => {
    if (s.chartRightPanels[cellId] === undefined) return s;
    const next = { ...s.chartRightPanels };
    delete next[cellId];
    return { chartRightPanels: next, hoveredCell: null };
  }),
  openScreenEditor: (window) => set({ dialog: { kind: "screen", window } }),
  openHotkeySheet: () => set({ dialog: { kind: "hotkey-sheet" } }),
  openSystemSettings: (menu) => set({ dialog: { kind: "system-settings", menu } }),
  setSystemSettingsMounted: (systemSettingsMounted) => set((s) => (s.systemSettingsMounted === systemSettingsMounted ? s : { systemSettingsMounted })),
  closeDialog: () => set({ dialog: null }),
  showToast: (text, options = {}) => set((s) => {
    const { tone = "info", undo } = isUndo(options) ? { undo: options } : options;
    const entry: ToastEntry = { id: ++toastId, text, tone, undo };
    return toastState(keepNewest([...visibleToasts(s).filter((toast) => toast.text !== text || toast.tone !== tone), entry]));
  }),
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

export function usePeriodTargetCellId(): WindowId {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const hoveredCell = useSelectionStore((s) => s.hoveredCell);
  return useLayoutStore((s) => periodTargetCellId(s.layout, { activeCell, hoveredCell }));
}

useUiStore.subscribe((state, previous) => {
  const { lists } = useWatchlistStore.getState();
  if (activeWatchlist(lists, state.prefs.activeWatchlistId).id !== activeWatchlist(lists, previous.prefs.activeWatchlistId).id) useSelectionStore.getState().setPutTarget(null);
});

onWindowTouch((id) => {
  const { hoveredCell, clearHoveredCell } = useSelectionStore.getState();
  if (hoveredCell !== null && hoveredCell !== id) clearHoveredCell();
});

useLayoutStore.subscribe((state, previous) => {
  if (state.layout.windows === previous.layout.windows) return;
  const { hoveredCell, clearHoveredCell } = useSelectionStore.getState();
  if (hoveredCell !== null && !chartWindows(state.layout).some((c) => c.id === hoveredCell)) clearHoveredCell();
});
