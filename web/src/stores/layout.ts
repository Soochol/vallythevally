import { create } from "zustand";
import type { IndexIntradayView } from "../api/generated/IndexIntradayView";
import type { IndexSeries } from "../api/generated/IndexSeries";
import type { InvestorView } from "../api/generated/InvestorView";
import type { LinkColor } from "../api/generated/LinkColor";
import type { NewsScope } from "../api/generated/NewsScope";
import type { Period } from "../api/generated/Period";
import type { Ranking } from "../api/generated/Ranking";
import type { SimilarLastRef } from "../api/generated/SimilarLastRef";
import type { SimilarWindowFilters } from "../api/generated/SimilarWindowFilters";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import type { IndicatorSpec, Placement as IndicatorPlacement } from "../chart/indicators/kinds";
import { clearLastLink, readLastLink, writeLastLink } from "../persist/lastLink";
import { sameDayLevels, type DayLevelsSettings } from "../chart/dayLevels";
import { samePriceLine, type PriceLineSettings } from "../chart/priceLine";
import * as edit from "../chart/settings";
import {
  applyPeriodSettings,
  type ChartSettings,
  type ChartStyle,
  defaultChartSettings,
  defaultPeriodSettings,
  type ExtremeBasis,
  extractPeriodSettings,
  type IndicatorAxis,
  type IndicatorConfig,
  mergePeriodSettings,
  type Panel,
  type PeriodApplyScope,
  type PeriodChartSettings,
  type PeriodProfile,
  periodProfileOf,
  type PriceScale,
} from "../chart/settings";
import { bringToFront, fitCanvas, rectsForArea } from "../layout/canvas/arrange";
import { workArea, type Area } from "../layout/canvas/geometry";
import { canvasWithVacancyFilled } from "../layout/canvas/vacancy";
import { attachFloat, closeDockWindow, floatOfWindow, frontFloat, reconcileOrigins, type DockOrigins } from "../layout/dock/floats";
import { fitDock } from "../layout/dock/fit";
import type { Size } from "../layout/dock/geometry";
import { placeBeside } from "../layout/dock/split";
import { findGroup, groupOfWindow, putTab, selectTab } from "../layout/dock/tree";
import { duplicateRefusal } from "../layout/duplicate";
import { fitTucked, isTucked, tuckInDock, tuckOnCanvas, tuckRefusal, untuck, visibleWindows, type TuckRefusal } from "../layout/tucked";
import { canCreateWindow, MAX_WINDOWS, windowId, WINDOW_KINDS, type WindowId, type WindowIdentity } from "../layout/kinds";
import type { CanvasPlacement, DockPlacement, Placement } from "../layout/placement";
import { isIndexCode } from "../lib/symbol";
import type { BrokerBoardScope, BrokerCards, BrokerView } from "../layout/windows/brokerPrefs";
import type { ProgramNetUnit, TradesFigure } from "../layout/windows/summaryFigures";
import { addSymbolToTapeMatrixFields, patchTapeMatrixFields, type TapeMatrixAddResult, type TapeMatrixWindowPatch } from "../layout/windows/tapeMatrixConfig";
import type { WatchGrid } from "../layout/windows/watchGrid";
import { hydrateBrokerBoardScopes, writeBrokerBoardScopes } from "../persist/brokerBoardScopes";
import { readDockOrigins, writeDockOrigins } from "../persist/dockOrigins";
import { writeGroupSymbols, type GroupSymbols } from "../persist/groupSymbols";
import { onWindowTouch, setListOwnerPreserver } from "./activeWindow";
import {
  chartWindow,
  chartWindows,
  chartWithSymbol,
  closeAvailability,
  groupSymbolForLink,
  isChartWindow,
  isFollowsWindow,
  isPinnableWindow,
  isWindowLocked,
  LAST_CHART_REASON,
  linkedWindowSymbol,
  LOCKED_WINDOW_NOTICE,
  pruneGroupSymbols,
  resolveChartTarget,
  resolveLastUsedLink,
  resolveNewWindowLink,
  resolveSearchSymbolTarget,
  seedGroupSymbols,
  seedSymbolForWindow,
} from "./layoutLinks";
import {
  ARRANGEMENT_STEPS,
  blankWindow,
  DEFAULT_LAYOUT,
  freeChartId,
  freeWindowId,
  switchCellPeriod,
  windowName,
  withOptional,
  withSettingsByPeriod,
  type Arrangement,
  type ArrangementStep,
  type ChartWindowState,
  type DockRoom,
  type EditableLayout,
  type NewWindowOptions,
  type OtherWindowKind,
  type PeriodApplyAllResult,
  type PeriodApplyAllSnapshot,
  type SymbolChange,
  type SymbolTarget,
  type WindowState,
} from "./layoutModel";
import {
  applyPeriodSettingsToWindow,
  patchIndexIntradayWindow,
  patchInvestorsWindow,
  patchNewsWindow,
  patchSimilarWindow,
  patchWatchGridWindow,
  restorePeriodSettingsOnWindow,
  returnToArrangementStep,
} from "./layoutMutations";
import { usePersistStore } from "./persist";
import { planSetClosure, planSymbolSet, setSurfaceOf, type SymbolSetPlan, type SymbolSetRefusal, type SymbolSetRequest } from "./symbolSetPlan";
import { useUiStore } from "./ui";
import { reclaimWindow, swapReclaimedWindow, type ReclaimedWindow } from "./windowReclaim";
import { windowRefs } from "./windowRefs";
import { passVisitorGate } from "./visitorGate";

export * from "./layoutLinks";
export * from "./layoutModel";
export type { GroupSymbols } from "../persist/groupSymbols";
export type { ReclaimedWindow } from "./windowReclaim";
export type { SymbolSetPlan, SymbolSetRefusal, SymbolSetRequest } from "./symbolSetPlan";
export { currentWatchMinWidth, windowRefs, type WindowRefOptions } from "./windowRefs";

export const useWindowName = (window: WindowIdentity): string => useLayoutStore((s) => windowName(s.layout.windows, window));

export const fittedDock = (layout: EditableLayout): DockPlacement => fitDock(layout.placement.dock, windowRefs(layout.windows));

let lastStepId = 0;

export type SymbolSetAddition = { kind: "added"; added: readonly WindowId[] } | { kind: "refused"; reason: SymbolSetRefusal };
export type SymbolSetClosing = { kind: "closed"; replacement: WindowId | null } | { kind: "refused"; reason: string } | { kind: "not-a-set" };

interface LoadLayoutOptions {
  readonly savedLayout?: EditableLayout;
  readonly dirty?: boolean;
  readonly hasDraft?: boolean;
}

interface LayoutState {
  layout: EditableLayout;
  savedLayout: EditableLayout;
  dirty: boolean;
  hasDraft: boolean;
  revision: number;
  session: number;
  steps: readonly ArrangementStep[];
  redos: readonly ArrangementStep[];
  dockOrigins: DockOrigins;
  lastUsedLink: LinkColor | null;
  groupSymbols: GroupSymbols;
  lockedWindows: readonly WindowId[];
  commitDock(edit: { session: number; expected: DockPlacement | null; next: DockPlacement }): boolean;
  attachFloat(floatId: string): void;
  workspaceArea: Size | null;
  setWorkspaceArea(area: Size | null): void;
  canvasArea: Area | null;
  setCanvasArea(area: Area | null): void;
  settlePlacement(placement: Placement, options?: { dirty?: boolean }): void;
  reshapePlacements(reshape: (arrangement: Arrangement) => Placement): void;
  commitCanvas(edit: { session: number; expected: CanvasPlacement; next: CanvasPlacement }): boolean;
  load(layout: EditableLayout, options?: LoadLayoutOptions): void;
  rename(name: string): void;
  applyServerRename(name: string): void;
  markSaved(savedLayout?: EditableLayout): void;
  noteSavedBaseline(savedLayout: EditableLayout): void;
  revert(): EditableLayout;
  arrange(next: Arrangement): void;
  undoArrangement(): void;
  redoArrangement(): void;
  setDock(dock: DockPlacement): void;
  settleDock(dock: DockPlacement): void;
  selectTab(window: WindowId): void;
  tuckWindow(window: WindowId): TuckRefusal | null;
  untuckWindow(window: WindowId): void;
  showWindow(kind: OtherWindowKind, targetGroup?: string, options?: NewWindowOptions): void;
  openWindow(kind: OtherWindowKind, targetGroup?: string, options?: NewWindowOptions): WindowId | null;
  duplicateWindow(window: WindowId): WindowId | null;
  addChart(from: WindowId, room: DockRoom | null, targetGroup?: string, options?: NewWindowOptions): WindowId | null;
  closeWindow(id: WindowId, replacement?: WindowId): boolean;
  planSymbolSet(request: SymbolSetRequest): SymbolSetPlan;
  addSymbolSet(request: SymbolSetRequest): SymbolSetAddition;
  closeSymbolSet(window: WindowId, activeCell: WindowId): SymbolSetClosing;
  setSymbol(cellId: WindowId, target: SymbolTarget): SymbolChange;
  setWindowSymbol(windowId: WindowId, target: SymbolTarget, options?: { unlock?: boolean }): SymbolChange;
  sendSymbol(sender: WindowId | null, cellId: WindowId, target: SymbolTarget): SymbolChange;
  sendSymbolToLink(link: LinkColor | null, activeCell: WindowId, target: SymbolTarget): SymbolChange;
  sendSymbolToChart(link: LinkColor | null, activeCell: WindowId, target: SymbolTarget): SymbolChange;
  openSymbolFromSearch(activeWinId: WindowId | null, activeCell: WindowId, target: SymbolTarget, options?: { unlock?: boolean }): SymbolChange;
  dropSymbolOnWindow(windowId: WindowId, target: SymbolTarget): SymbolChange;
  commitInlineSymbol(windowId: WindowId, target: SymbolTarget): SymbolChange;
  toggleWindowLock(window: WindowId, activeCell: WindowId): void;
  setLink(window: WindowId, link: LinkColor | null, activeCell: WindowId): void;
  setWindowWatchGrid(window: WindowId, grid: WatchGrid | null): void;
  setWindowScreen(window: WindowId, screen: string | null): void;
  setWindowRanking(window: WindowId, ranking: Ranking): void;
  setWindowSimilar(window: WindowId, patch: { lastRef?: SimilarLastRef | null; filters?: SimilarWindowFilters | null }): void;
  setWindowIndexIntraday(window: WindowId, patch: { series?: readonly IndexSeries[] | null; view?: IndexIntradayView | null }): void;
  setInvestorsView(window: WindowId, view: InvestorView | null): void;
  setNewsScope(window: WindowId, scope: NewsScope): void;
  setWindowTapeMatrix(window: WindowId, patch: TapeMatrixWindowPatch): void;
  addTapeMatrixSymbol(window: WindowId, code: SymbolCode, venue?: Venue): TapeMatrixAddResult;
  setBrokersView(window: WindowId, view: BrokerView): void;
  setBrokersCards(window: WindowId, cards: BrokerCards): void;
  setTradesFigure(window: WindowId, figure: TradesFigure): void;
  setProgramNetUnit(window: WindowId, unit: ProgramNetUnit): void;
  setBrokersBoardScope(window: WindowId, scope: BrokerBoardScope): void;
  pinSymbol(window: WindowId, code: SymbolCode | null): void;
  setPeriod(cellId: WindowId, p: Period): void;
  setStyle(cellId: WindowId, s: ChartStyle): void;
  setScale(cellId: WindowId, s: PriceScale): void;
  setVisibleBars(cellId: WindowId, n: number | null): void;
  setRightOffset(cellId: WindowId, n: number): void;
  setShowExtremes(cellId: WindowId, on: boolean): void;
  setShowLegend(cellId: WindowId, on: boolean): void;
  setShowOhlcChange(cellId: WindowId, on: boolean): void;
  setExtremeBasis(cellId: WindowId, basis: ExtremeBasis): void;
  setShowDaySeparators(cellId: WindowId, on: boolean): void;
  setShowHorzGrid(cellId: WindowId, on: boolean): void;
  setShowVertGrid(cellId: WindowId, on: boolean): void;
  setRegularHoursOnly(cellId: WindowId, on: boolean): void;
  setCandlesOnTop(cellId: WindowId, on: boolean): void;
  setScalePriceOnly(cellId: WindowId, on: boolean): void;
  setDayLevels(cellId: WindowId, dayLevels: DayLevelsSettings): void;
  setPriceLine(cellId: WindowId, priceLine: PriceLineSettings): void;
  setChartSettings(cellId: WindowId, settings: ChartSettings): void;
  patchPeriodSettings(cellId: WindowId, profile: PeriodProfile, edit: (settings: PeriodChartSettings) => PeriodChartSettings): void;
  applyPeriodSettingsToAll(sourceCellId: WindowId, scope?: PeriodApplyScope): PeriodApplyAllResult | null;
  restorePeriodSettingsBatch(snapshot: PeriodApplyAllSnapshot): void;
  addIndicator(cellId: WindowId, spec: IndicatorSpec, style: IndicatorConfig["style"], placement?: IndicatorPlacement): string | null;
  updateIndicator(cellId: WindowId, id: string, patch: edit.IndicatorPatch): void;
  setIndicatorPlacement(cellId: WindowId, id: string, placement: IndicatorPlacement, panel?: Panel, at?: number): void;
  removeIndicator(cellId: WindowId, id: string): void;
  movePanel(cellId: WindowId, panelId: string, step: -1 | 1): void;
  reorderPanel(cellId: WindowId, panelId: string, insertAt: number): void;
  reorderPriceIndicator(cellId: WindowId, indicatorId: string, place: edit.PriceReorderPlace): void;
  mergeIndicatorIntoPanel(cellId: WindowId, indicatorId: string, targetPanelId: "price" | Panel["id"]): void;
  splitIndicatorToNewPanel(cellId: WindowId, indicatorId: string, insertAt: number): void;
  setIndicatorAxis(cellId: WindowId, indicatorId: string, axis: IndicatorAxis): void;
  takeRightAxis(cellId: WindowId, indicatorId: string): void;
  togglePanel(cellId: WindowId, panelId: string): void;
  setPanelStretches(cellId: WindowId, stretches: readonly Panel["stretch"][]): void;
  addCompare(cellId: WindowId, code: SymbolCode): void;
  removeCompare(cellId: WindowId, code: SymbolCode): void;
}

const withReclaimed = (step: ArrangementStep, reclaimed: readonly ReclaimedWindow[] | undefined): ArrangementStep => (reclaimed ? { ...step, reclaimed } : step);

const stepFrom = ({ dockOrigins, groupSymbols, layout, lockedWindows }: LayoutState): ArrangementStep => ({
  id: ++lastStepId,
  dockOrigins,
  groupSymbols,
  lockedWindows,
  before: { windows: layout.windows, placement: layout.placement },
});

type LayoutSessionReset = Pick<
  LayoutState,
  "layout" | "dockOrigins" | "lastUsedLink" | "groupSymbols" | "lockedWindows" | "steps" | "redos" | "session"
>;

function tuckedFitted(layout: EditableLayout): EditableLayout {
  const placement = fitTucked(layout.placement, layout.windows, useUiStore.getState().prefs.placementMode);
  return placement === layout.placement ? layout : { ...layout, placement };
}

function sessionStateFor(stored: EditableLayout, preferredLink: LinkColor | null, session: number): LayoutSessionReset {
  const layout = tuckedFitted(stored);
  return {
    layout,
    dockOrigins: readDockOrigins(layout),
    lastUsedLink: resolveLastUsedLink(layout.windows, preferredLink),
    groupSymbols: seedGroupSymbols(layout),
    lockedWindows: layout.windows.filter((w) => w.link !== null && isPinnableWindow(w) && w.symbol !== undefined).map((w) => w.id),
    steps: [],
    redos: [],
    session: session + 1,
  };
}

export const useLayoutStore = create<LayoutState>()((set, get) => {
  const reclaimWindowIds = (layoutId: string, windows: readonly string[]) => {
    const reclaimed = windows.map((window) => reclaimWindow(layoutId, window));
    set((s) => ({ steps: s.steps.map((step, i) => (i === s.steps.length - 1 ? withReclaimed(step, reclaimed) : step)) }));
  };
  const canvasActive = () => useUiStore.getState().prefs.placementMode === "canvas" && get().canvasArea !== null;
  const returnedLayoutFitted = (layout: EditableLayout): EditableLayout => {
    const { canvasArea } = get();
    const { canvas, tucked } = layout.placement;
    if (!canvasActive() || !canvasArea || !canvas) return tuckedFitted(layout);
    const fitted = fitCanvas(canvas, windowRefs(layout.windows), canvasArea, tucked);
    return tuckedFitted(fitted === canvas ? layout : { ...layout, placement: { ...layout.placement, canvas: fitted } });
  };
  const arrangeCanvas = (windows: WindowState[], canvas: CanvasPlacement, mode: "dirty" | "quiet" = "dirty") => {
    const { layout } = get();
    if (windows === layout.windows && canvas === layout.placement.canvas) return;
    arrange({ windows, placement: { ...layout.placement, canvas } }, mode);
  };
  const settle = (dock: DockPlacement) =>
    set((s) => (dock === s.layout.placement.dock ? s : { dockOrigins: reconcileOrigins(s.layout.placement.dock, dock, s.dockOrigins), layout: { ...s.layout, placement: { ...s.layout.placement, dock } }, hasDraft: true, revision: s.revision + 1 }));
  const setSurface = () => setSurfaceOf(canvasActive(), get().canvasArea, get().workspaceArea);
  const arrange = ({ windows, placement: requested }: Arrangement, mode: "dirty" | "quiet" = "dirty", linked?: GroupSymbols) =>
    set((s) => {
      if (windows === s.layout.windows && requested === s.layout.placement) return s;
      const placement = fitTucked(requested, windows, useUiStore.getState().prefs.placementMode);
      const step = stepFrom(s);
      const lastUsedLink = resolveLastUsedLink(windows, s.lastUsedLink);
      return { dockOrigins: reconcileOrigins(fittedDock(s.layout), placement.dock, s.dockOrigins), groupSymbols: pruneGroupSymbols(windows, linked ? { ...s.groupSymbols, ...linked } : s.groupSymbols), lastUsedLink, layout: { ...s.layout, windows, placement }, steps: [...s.steps, step].slice(-ARRANGEMENT_STEPS), redos: [], ...(mode === "dirty" ? { dirty: true } : {}), hasDraft: true, revision: s.revision + 1 };
    });
  const arrangeDock = (windows: WindowState[], dock: DockPlacement, mode: "dirty" | "quiet" = "dirty") => {
    const { layout } = get();
    if (windows === layout.windows && dock === layout.placement.dock) return;
    arrange({ windows, placement: { ...layout.placement, dock } }, mode);
  };
  const patchWindows = (f: (w: WindowState) => WindowState, mode: "dirty" | "quiet" = "dirty") =>
    set((s) => {
      const windows = s.layout.windows.map(f);
      if (windows.every((w, i) => w === s.layout.windows[i])) return s;
      return { layout: { ...s.layout, windows }, ...(mode === "dirty" ? { dirty: true } : {}), hasDraft: true, revision: s.revision + 1 };
    });
  const patchCell = (cellId: WindowId, f: (c: ChartWindowState) => ChartWindowState, mode: "dirty" | "quiet" = "dirty") =>
    patchWindows((w) => (isChartWindow(w) && w.id === cellId ? f(w) : w), mode);
  const setPinnableSymbol = (id: WindowId, code: SymbolCode | null) =>
    patchWindows((w) => (w.id === id && isPinnableWindow(w) ? withOptional(w, "symbol", code) : w));
  const openIn = (charts: readonly ChartWindowState[], target: SymbolTarget): SymbolChange => {
    const ids = new Set<WindowId>(charts.map((c) => c.id));
    const changed = charts.filter((c) => c.symbol !== target.code).map((c) => c.id);
    patchWindows((w) => {
      if (!isChartWindow(w) || !ids.has(w.id)) return w;
      return w.symbol === target.code ? w : { ...w, symbol: target.code };
    }, "quiet");
    return { changed, notice: null };
  };
  const patchSetting = <K extends "style" | "scale" | "visibleBars" | "rightOffset" | "showExtremes" | "showLegend" | "showOhlcChange" | "extremeBasis" | "showDaySeparators" | "showHorzGrid" | "showVertGrid" | "regularHoursOnly" | "candlesOnTop" | "scalePriceOnly">(cellId: WindowId, key: K, value: ChartSettings[K]) =>
    patchCell(cellId, (c) => (c.chartSettings[key] === value ? c : { ...c, chartSettings: { ...c.chartSettings, [key]: value } }));
  const patchSettings = (cellId: WindowId, f: (s: ChartSettings) => ChartSettings) =>
    patchCell(cellId, (c) => {
      const next = f(c.chartSettings);
      return next === c.chartSettings ? c : { ...c, chartSettings: next };
    });
  return {
    layout: DEFAULT_LAYOUT,
    savedLayout: DEFAULT_LAYOUT,
    dirty: false,
    hasDraft: false,
    revision: 0,
    session: 0,
    steps: [],
    redos: [],
    dockOrigins: new Map(),
    lastUsedLink: null,
    groupSymbols: seedGroupSymbols(DEFAULT_LAYOUT),
    lockedWindows: [],
    commitDock: ({ session, expected, next }) => {
      const state = get();
      if (useUiStore.getState().prefs.placementMode !== "dock" || session !== state.session || expected !== state.layout.placement.dock) return false;
      if (next !== expected && JSON.stringify(next) !== JSON.stringify(expected ?? fittedDock(state.layout))) arrangeDock(state.layout.windows, next);
      return true;
    },
    attachFloat: (floatId) => {
      const state = get();
      const dock = state.layout.placement.dock;
      if (dock && useUiStore.getState().prefs.placementMode === "dock") state.commitDock({ session: state.session, expected: dock, next: attachFloat(dock, floatId, state.dockOrigins, windowRefs(state.layout.windows), state.layout.placement.tucked) });
    },
    workspaceArea: null,
    setWorkspaceArea: (workspaceArea) => set({ workspaceArea }),
    canvasArea: null,
    setCanvasArea: (canvasArea) => set({ canvasArea }),
    settlePlacement: (placement, options) => set((s) => {
      if (placement === s.layout.placement) return s;
      const initializedDock = s.layout.placement.dock === null && placement.dock !== null;
      const initializedCanvas = s.layout.placement.canvas === null && placement.canvas !== null;
      const fill = (step: ArrangementStep): ArrangementStep => ({
        ...step,
        before: {
          ...step.before,
          placement: {
            ...step.before.placement,
            dock: initializedDock && step.before.placement.dock === null ? placement.dock : step.before.placement.dock,
            canvas: initializedCanvas && step.before.placement.canvas === null ? placement.canvas : step.before.placement.canvas,
          },
        },
      });
      const steps = initializedDock || initializedCanvas ? s.steps.map(fill) : s.steps;
      const redos = initializedDock || initializedCanvas ? s.redos.map(fill) : s.redos;
      const dirty = options?.dirty !== false;
      return { dockOrigins: reconcileOrigins(s.layout.placement.dock, placement.dock, s.dockOrigins), layout: { ...s.layout, placement }, steps, redos, ...(dirty ? { dirty: true, hasDraft: true, revision: s.revision + 1 } : {}) };
    }),
    reshapePlacements: (reshape) => set((s) => {
      const placement = reshape(s.layout);
      const reshapeStep = (step: ArrangementStep): ArrangementStep => {
        const reshaped = reshape(step.before);
        return reshaped === step.before.placement ? step : { ...step, before: { ...step.before, placement: reshaped } };
      };
      const history = { steps: s.steps.map(reshapeStep), redos: s.redos.map(reshapeStep) };
      if (placement === s.layout.placement) return history;
      return { ...history, dockOrigins: reconcileOrigins(s.layout.placement.dock, placement.dock, s.dockOrigins), layout: { ...s.layout, placement }, dirty: true, hasDraft: true, revision: s.revision + 1 };
    }),
    commitCanvas: ({ session, expected, next }) => {
      const state = get();
      if (!canvasActive() || session !== state.session || expected !== state.layout.placement.canvas) return false;
      const sameOrder = next.order.length === expected.order.length && next.order.every((id, index) => id === expected.order[index]);
      const nextTop = next.alwaysOnTop ?? [];
      const expectedTop = expected.alwaysOnTop ?? [];
      const sameAlwaysOnTop = nextTop.length === expectedTop.length && nextTop.every((id, index) => id === expectedTop[index]);
      const sameRects = Object.keys(next.rects).length === Object.keys(expected.rects).length && Object.entries(next.rects).every(([id, rect]) => {
        const before = expected.rects[windowId(id)];
        return before && rect.x === before.x && rect.y === before.y && rect.w === before.w && rect.h === before.h;
      });
      if (sameOrder && sameAlwaysOnTop && sameRects) return true;
      arrangeCanvas(state.layout.windows, next, sameRects && sameAlwaysOnTop ? "quiet" : "dirty");
      return true;
    },
    load: (rawLayout, options) => set((s) => {
      const layout = hydrateBrokerBoardScopes(rawLayout);
      const savedLayout = options?.savedLayout ? hydrateBrokerBoardScopes(options.savedLayout) : layout;
      const dirty = options?.dirty ?? false;
      const hasDraft = options?.hasDraft ?? dirty;
      const switching = s.session > 0 && layout.id !== s.layout.id;
      return {
        ...sessionStateFor(layout, switching ? null : readLastLink(), s.session),
        savedLayout,
        dirty,
        hasDraft,
      };
    }),
    rename: (name) => set((s) => s.layout.name === name ? s : { layout: { ...s.layout, name }, dirty: true, hasDraft: true, revision: s.revision + 1 }),
    applyServerRename: (name) => set((s) => {
      const nextLayout = s.layout.name === name ? s.layout : { ...s.layout, name };
      const nextSaved = s.savedLayout.name === name ? s.savedLayout : { ...s.savedLayout, name };
      if (nextLayout === s.layout && nextSaved === s.savedLayout) return s;
      return { layout: nextLayout, savedLayout: nextSaved };
    }),
    markSaved: (savedLayout) => set((s) => ({ savedLayout: savedLayout ?? s.layout, dirty: false, hasDraft: false })),
    noteSavedBaseline: (savedLayout) => set({ savedLayout, hasDraft: true }),
    revert: () => {
      const saved = get().savedLayout;
      set((s) => ({
        ...sessionStateFor(s.savedLayout, s.lastUsedLink, s.session),
        dirty: false,
        hasDraft: false,
      }));
      return saved;
    },
    arrange: (next) => arrange(next, "dirty"),
    undoArrangement: () => {
      const step = get().steps.at(-1);
      if (!step) return;
      const current = step.reclaimed?.map(swapReclaimedWindow);
      set((s) => {
        const redo = withReclaimed(stepFrom(s), current);
        const returned = returnToArrangementStep(s, step);
        return { ...returned, layout: returnedLayoutFitted(returned.layout), dirty: true, hasDraft: true, steps: s.steps.slice(0, -1), redos: [...s.redos, redo].slice(-ARRANGEMENT_STEPS) };
      });
    },
    redoArrangement: () => {
      const redo = get().redos.at(-1);
      if (!redo) return;
      const current = redo.reclaimed?.map(swapReclaimedWindow);
      set((s) => {
        const step = withReclaimed(stepFrom(s), current);
        const returned = returnToArrangementStep(s, redo);
        return { ...returned, layout: returnedLayoutFitted(returned.layout), dirty: true, hasDraft: true, steps: [...s.steps, step].slice(-ARRANGEMENT_STEPS), redos: s.redos.slice(0, -1) };
      });
    },
    setDock: (dock) => arrangeDock(get().layout.windows, dock),
    settleDock: settle,
    tuckWindow: (window) => {
      const { layout, canvasArea } = get();
      const { windows, placement } = layout;
      if (!windows.some((w) => w.id === window) || isTucked(placement, window)) return null;
      const refs = windowRefs(windows);
      const onCanvas = canvasActive() && canvasArea;
      const refusal = tuckRefusal(placement, windows, window, onCanvas ? "canvas" : "dock");
      if (refusal) return refusal;
      if (onCanvas) {
        const canvas = fitCanvas(placement.canvas, refs, onCanvas, placement.tucked);
        arrange({ windows, placement: tuckOnCanvas({ ...placement, canvas }, window, { windows: refs, area: onCanvas }) });
      } else {
        arrange({ windows, placement: tuckInDock({ ...placement, dock: fittedDock(layout) }, window, windows) });
      }
      return null;
    },
    untuckWindow: (window) => {
      const { layout, canvasArea, workspaceArea } = get();
      const { windows, placement } = layout;
      const area = canvasArea ?? (workspaceArea && workArea(workspaceArea.w, workspaceArea.h));
      if (!area) return;
      const dock = canvasActive() ? placement.dock : fittedDock(layout);
      if (isTucked(placement, window)) arrange({ windows, placement: untuck({ ...placement, dock }, window, { windows: windowRefs(windows), area }) });
    },
    selectTab: (window) => {
      const { layout, canvasArea } = get();
      if (isTucked(layout.placement, window)) {
        get().untuckWindow(window);
        return;
      }
      if (canvasActive() && canvasArea) {
        arrangeCanvas(layout.windows, bringToFront(fitCanvas(layout.placement.canvas, windowRefs(layout.windows), canvasArea, layout.placement.tucked), window), "quiet");
        return;
      }
      const dock = fittedDock(layout);
      const float = floatOfWindow(dock, window);
      if (float) {
        const selected = selectTab(dock, window);
        const fronted = frontFloat(selected, float.id);
        if (fronted !== selected) arrangeDock(layout.windows, fronted, "quiet");
        else if (selected !== dock) settle(selected);
      } else {
        settle(selectTab(dock, window));
      }
    },
    showWindow: (kind, targetGroup, options) => {
      const { windows, placement } = get().layout;
      const ofKind = windows.filter((w) => w.kind === kind);
      const shown = visibleWindows(ofKind, placement)[0] ?? ofKind[0];
      if (!shown) {
        get().openWindow(kind, targetGroup, options);
        return;
      }
      if (isTucked(placement, shown.id)) {
        get().untuckWindow(shown.id);
        return;
      }
      const canvasArea = get().canvasArea;
      if (canvasActive() && canvasArea) {
        arrangeCanvas(windows, bringToFront(fitCanvas(placement.canvas, windowRefs(windows), canvasArea, placement.tucked), shown.id), "quiet");
        return;
      }
      const dock = fittedDock(get().layout);
      if (targetGroup && !findGroup(dock.root, targetGroup)) return;
      if (targetGroup && groupOfWindow(dock.root, shown.id)?.id !== targetGroup) arrangeDock(windows, putTab(dock, shown.id, targetGroup));
      else get().selectTab(shown.id);
    },
    openWindow: (kind, targetGroup, options) => {
      if (!passVisitorGate({ window: kind })) return null;
      const { layout, lastUsedLink, groupSymbols } = get();
      const { windows, placement } = layout;
      if (!canCreateWindow(kind) || windows.length >= MAX_WINDOWS || windows.filter((w) => w.kind === kind).length >= WINDOW_KINDS[kind].maxCount) return null;
      const canvasArea = get().canvasArea;
      const useCanvas = canvasActive() && canvasArea !== null;
      const dock = useCanvas ? null : fittedDock(layout);
      if (dock && targetGroup && !findGroup(dock.root, targetGroup)) return null;
      const link = resolveNewWindowLink(layout, kind, lastUsedLink, groupSymbols, options?.activeWindow ?? null, options?.link);
      const id = freeWindowId(windows, kind);
      const next = [...windows, blankWindow(id, kind, useUiStore.getState().prefs.venue, link)];
      if (useCanvas) {
        arrangeCanvas(next, bringToFront(fitCanvas(placement.canvas, windowRefs(next), canvasArea, placement.tucked), id));
      } else {
        arrangeDock(next, targetGroup ? putTab(dock!, id, targetGroup) : selectTab(fitDock(placement.dock, windowRefs(next)), id));
      }
      const nextLastUsedLink = resolveLastUsedLink(next, link, get().lastUsedLink);
      if (nextLastUsedLink !== get().lastUsedLink) {
        set({ lastUsedLink: nextLastUsedLink });
      }
      reclaimWindowIds(get().layout.id, [id]);
      return id;
    },
    duplicateWindow: (window) => {
      const { layout, lockedWindows } = get();
      const source = layout.windows.find((w) => w.id === window);
      if (!source || !canCreateWindow(source.kind) || canvasActive() || duplicateRefusal(layout.windows, source)) return null;
      const dock = fittedDock(layout);
      const group = groupOfWindow(dock.root, window);
      if (!group) return null;
      const id = source.kind === "chart" ? freeChartId(layout.windows) : freeWindowId(layout.windows, source.kind);
      arrangeDock([...layout.windows, { ...source, id }], putTab(dock, id, group.id, group.tabs.indexOf(window) + 1));
      if (source.kind !== "chart") reclaimWindowIds(layout.id, [id]);
      else if (lockedWindows.includes(window)) set((s) => ({ lockedWindows: [...s.lockedWindows, id] }));
      return id;
    },
    addChart: (from, room, targetGroup, options) => {
      const { layout, lastUsedLink, groupSymbols } = get();
      const canvasArea = get().canvasArea;
      if (layout.windows.length >= MAX_WINDOWS || chartWindows(layout).length >= WINDOW_KINDS.chart.maxCount) return null;
      const useCanvas = canvasActive() && canvasArea !== null;
      const dock = useCanvas ? null : fittedDock(layout);
      if (dock && targetGroup && !findGroup(dock.root, targetGroup)) return null;
      const source = chartWindow(layout, from);
      const templates = useUiStore.getState().prefs.chartPeriodTemplates;
      const link = resolveNewWindowLink(layout, "chart", lastUsedLink, groupSymbols, options?.activeWindow ?? source.id, options?.link);
      const targetGroupSymbol = link === null ? null : groupSymbolForLink(layout, link, groupSymbols);
      const id = freeChartId(layout.windows);
      const baseAdded: ChartWindowState = { id, link, kind: "chart", symbol: source.symbol, period: source.period, chartSettings: defaultChartSettings(source.period, templates) };
      const added = targetGroupSymbol !== null ? chartWithSymbol(baseAdded, targetGroupSymbol) : baseAdded;
      const windows = [...layout.windows, added];
      if (useCanvas) {
        arrangeCanvas(windows, bringToFront(fitCanvas(layout.placement.canvas, windowRefs(windows), canvasArea, layout.placement.tucked), id));
      } else {
        const refs = windowRefs(windows);
        arrangeDock(windows, targetGroup ? putTab(dock!, id, targetGroup) : selectTab(fitDock(room ? placeBeside(dock!, id, source.id, { ...room, windows: refs }) : dock!, refs), id));
      }
      if (link !== null) {
        set((s) => ({ lastUsedLink: link, ...(targetGroupSymbol === null || s.groupSymbols[link] === undefined ? { groupSymbols: { ...s.groupSymbols, [link]: added.symbol } } : {}) }));
      }
      return id;
    },
    closeWindow: (id, replacement) => {
      const { layout } = get();
      const closing = layout.windows.find((w) => w.id === id);
      if (!closing || !closeAvailability(layout, closing).canClose) return false;
      const windows = layout.windows.filter((w) => w !== closing);
      const canvasArea = get().canvasArea;
      if (canvasActive() && canvasArea) {
        const before = windowRefs(layout.windows);
        const { tucked } = layout.placement;
        const boxes = rectsForArea(fitCanvas(layout.placement.canvas, before, canvasArea, tucked), before, canvasArea);
        const others = new Map(visibleWindows(windows, layout.placement).map((window) => [window.id, boxes[window.id]!]));
        const fitted = fitCanvas(layout.placement.canvas, windowRefs(windows), canvasArea, tucked);
        const canvas = isTucked(layout.placement, closing.id) ? fitted : canvasWithVacancyFilled(fitted, boxes[closing.id]!, others, canvasArea);
        arrangeCanvas(windows, replacement ? bringToFront(canvas, replacement) : canvas);
      } else {
        const dock = closeDockWindow(fittedDock(layout), id, windowRefs(windows));
        arrangeDock(windows, replacement ? selectTab(dock, replacement) : dock);
      }
      set((s) => (s.lockedWindows.includes(id) ? { lockedWindows: s.lockedWindows.filter((w) => w !== id) } : s));
      return true;
    },
    planSymbolSet: (request) => {
      const surface = setSurface();
      if (!surface) return { kind: "refused", reason: { kind: "nothing-shown" } };
      return planSymbolSet(get().layout, get().lastUsedLink, surface, request);
    },
    addSymbolSet: (request) => {
      const plan = get().planSymbolSet(request);
      if (plan.kind === "refused") return plan;
      arrange(plan, "dirty", { [plan.link]: request.target.code });
      reclaimWindowIds(get().layout.id, plan.windows.filter((w) => !isChartWindow(w) && plan.added.includes(w.id)).map((w) => w.id));
      return { kind: "added", added: plan.added };
    },
    closeSymbolSet: (window, activeCell) => {
      const surface = setSurface();
      if (!surface) return { kind: "not-a-set" };
      const plan = planSetClosure(get().layout, surface, window);
      if (plan.kind === "not-a-set") return plan;
      if (plan.kind === "last-chart") return { kind: "refused", reason: LAST_CHART_REASON };
      const { windows, closed } = plan;
      const charts = windows.filter(isChartWindow);
      const replacement = closed.has(activeCell) ? (visibleWindows(charts, plan.placement)[0] ?? charts[0]!).id : null;
      let { placement } = plan;
      if (replacement && surface.mode === "canvas" && placement.canvas) placement = { ...placement, canvas: bringToFront(placement.canvas, replacement) };
      if (replacement && surface.mode === "dock" && placement.dock) placement = { ...placement, dock: selectTab(placement.dock, replacement) };
      arrange({ windows, placement });
      set((s) => (s.lockedWindows.some((id) => closed.has(id)) ? { lockedWindows: s.lockedWindows.filter((id) => !closed.has(id)) } : s));
      return { kind: "closed", replacement };
    },
    setSymbol: (cellId, target) => {
      const { layout, lockedWindows } = get();
      const chart = chartWindows(layout).find((w) => w.id === cellId);
      if (!chart) return { changed: [], notice: null };
      if (isWindowLocked(chart, lockedWindows)) return { changed: [], notice: LOCKED_WINDOW_NOTICE };
      if (chart.link !== null) return get().sendSymbolToLink(chart.link, cellId, target);
      return openIn([chart], target);
    },
    setWindowSymbol: (id, target, options) => {
      const { layout, lockedWindows } = get();
      const win = layout.windows.find((w) => w.id === id);
      if (!win || !isFollowsWindow(win)) return { changed: [], notice: null };
      if (isWindowLocked(win, lockedWindows)) {
        if (!options?.unlock) return { changed: [], notice: LOCKED_WINDOW_NOTICE };
        if (isPinnableWindow(win) && isIndexCode(target.code)) return { changed: [], notice: null };
        set((s) => ({ lockedWindows: s.lockedWindows.filter((w) => w !== id) }));
        if (win.link !== null) {
          const prevPinned = isPinnableWindow(win) ? win.symbol : undefined;
          if (prevPinned !== undefined) setPinnableSymbol(id, null);
          const routed = get().sendSymbolToLink(win.link, id, target);
          if (prevPinned !== undefined && prevPinned !== target.code && !routed.changed.includes(id)) {
            return { changed: [...routed.changed, id], notice: routed.notice };
          }
          return routed;
        }
      }
      if (isChartWindow(win)) {
        if (win.link !== null && win.symbol !== target.code) {
          set((s) => ({ lockedWindows: s.lockedWindows.includes(id) ? s.lockedWindows : [...s.lockedWindows, id] }));
        }
        return openIn([win], target);
      }
      if (isPinnableWindow(win)) {
        if (isIndexCode(target.code)) return { changed: [], notice: null };
        if (win.symbol === target.code) return { changed: [], notice: null };
        setPinnableSymbol(id, target.code);
        return { changed: [id], notice: null };
      }
      return { changed: [], notice: null };
    },
    sendSymbol: (sender, cellId, target) => {
      const { layout } = get();
      if (sender === null) return get().setSymbol(cellId, target);
      const link = layout.windows.find((w) => w.id === sender)?.link ?? null;
      if (link === null) return { changed: [], notice: null };
      if (!layout.windows.some((w) => w.link === link && isFollowsWindow(w))) return { changed: [], notice: null };
      return get().sendSymbolToLink(link, cellId, target);
    },
    sendSymbolToLink: (link, activeCell, target) => {
      const { layout, lockedWindows, groupSymbols } = get();
      if (link === null) {
        const targetChart = chartWindows(layout).find((w) => w.id === activeCell);
        return targetChart ? get().setSymbol(targetChart.id, target) : { changed: [], notice: null };
      }
      const followers = layout.windows.filter((w) => w.link === link && isFollowsWindow(w));
      if (followers.length === 0) {
        const targetChart = chartWindow(layout, activeCell);
        return targetChart ? get().setSymbol(targetChart.id, target) : { changed: [], notice: null };
      }
      const unlockedFollowers = followers.filter((w) => !isWindowLocked(w, lockedWindows));
      if (unlockedFollowers.length === 0) {
        return { changed: [], notice: LOCKED_WINDOW_NOTICE };
      }
      const prevSymbol = groupSymbols[link];
      const nextLastUsedLink = resolveLastUsedLink(layout.windows, link, get().lastUsedLink);
      if (prevSymbol !== target.code || get().lastUsedLink !== nextLastUsedLink) {
        set((s) => ({
          groupSymbols: { ...s.groupSymbols, [link]: target.code },
          ...(nextLastUsedLink !== s.lastUsedLink ? { lastUsedLink: nextLastUsedLink } : {}),
        }));
      }
      const charts = unlockedFollowers.filter(isChartWindow);
      if (charts.length > 0) return openIn(charts, target);
      return { changed: prevSymbol === target.code ? [] : unlockedFollowers.map((w) => w.id), notice: null };
    },
    sendSymbolToChart: (link, activeCell, target) => {
      const { layout, lockedWindows } = get();
      const resolved = resolveChartTarget(layout, lockedWindows, link, activeCell);
      if (resolved.kind === "none") return { changed: [], notice: null };
      if (resolved.kind === "locked") return { changed: [], notice: LOCKED_WINDOW_NOTICE };
      if (resolved.kind === "chart") return get().setSymbol(resolved.chartId, target);
      return get().sendSymbolToLink(resolved.link, activeCell, target);
    },
    openSymbolFromSearch: (activeWinId, activeCell, target, options) => {
      const { layout, lastUsedLink, lockedWindows } = get();
      const activeWin = activeWinId !== null ? layout.windows.find((w) => w.id === activeWinId) : undefined;
      const resolved = resolveSearchSymbolTarget(layout, activeWin, lastUsedLink);
      if (resolved.kind === "window") {
        return get().setWindowSymbol(resolved.windowId, target, options);
      }
      if (resolved.kind === "chart") {
        return get().sendSymbolToChart(resolved.link, activeCell, target);
      }
      if (
        options?.unlock
        && activeWin !== undefined
        && activeWin.link === resolved.link
        && isWindowLocked(activeWin, lockedWindows)
      ) {
        return get().setWindowSymbol(activeWin.id, target, { unlock: true });
      }
      return get().sendSymbolToLink(resolved.link, activeCell, target);
    },
    dropSymbolOnWindow: (id, target) => {
      const { layout, lockedWindows } = get();
      const win = layout.windows.find((w) => w.id === id);
      if (!win) return { changed: [], notice: null };
      if (isWindowLocked(win, lockedWindows)) {
        if (isChartWindow(win) || isPinnableWindow(win)) return get().commitInlineSymbol(id, target);
        return { changed: [], notice: LOCKED_WINDOW_NOTICE };
      }
      if (win.link !== null) {
        if (isChartWindow(win) || isPinnableWindow(win)) {
          return get().sendSymbolToLink(win.link, id, target);
        }
        return { changed: [], notice: null };
      }
      return get().setWindowSymbol(id, target);
    },
    commitInlineSymbol: (id, target) => {
      const { layout, lockedWindows } = get();
      const win = layout.windows.find((w) => w.id === id);
      if (!win || !isFollowsWindow(win)) return { changed: [], notice: null };
      if (isPinnableWindow(win) && isIndexCode(target.code)) {
        return { changed: [], notice: "이 창은 주식만 볼 수 있습니다" };
      }
      if (isWindowLocked(win, lockedWindows) || win.link === null) {
        if (isChartWindow(win)) return openIn([win], target);
        if (isPinnableWindow(win)) {
          if (win.symbol === target.code) return { changed: [], notice: null };
          setPinnableSymbol(id, target.code);
          return { changed: [id], notice: null };
        }
        return { changed: [], notice: null };
      }
      return get().sendSymbolToLink(win.link, id, target);
    },
    toggleWindowLock: (id, activeCell) => {
      const { layout, lockedWindows, groupSymbols } = get();
      const win = layout.windows.find((w) => w.id === id);
      if (!win || !isFollowsWindow(win) || win.link === null) return;
      if (isWindowLocked(win, lockedWindows)) {
        set((s) => ({ lockedWindows: s.lockedWindows.filter((w) => w !== id) }));
        if (isPinnableWindow(win) && win.symbol !== undefined) {
          setPinnableSymbol(id, null);
        } else if (isChartWindow(win) && win.link !== null) {
          const groupCode = groupSymbols[win.link] ?? chartWindows(layout).find((c) => c.id !== id && c.link === win.link)?.symbol;
          if (groupCode) openIn([win], { code: groupCode });
        }
        return;
      }
      set((s) => ({ lockedWindows: s.lockedWindows.includes(id) ? s.lockedWindows : [...s.lockedWindows, id] }));
      if (isPinnableWindow(win)) {
        const current = linkedWindowSymbol(layout, id, activeCell, groupSymbols);
        if (current !== null && !isIndexCode(current)) setPinnableSymbol(id, current);
      }
    },
    setLink: (id, link, activeCell) => {
      set((s) => {
        const target = s.layout.windows.find((w) => w.id === id);
        if (!target) return s;
        if (target.link === link) {
          const nextLastUsedLink = resolveLastUsedLink(s.layout.windows, link, s.lastUsedLink);
          return nextLastUsedLink === s.lastUsedLink ? s : { lastUsedLink: nextLastUsedLink };
        }
        const targetGroupSymbol = link === null ? null : groupSymbolForLink(s.layout, link, s.groupSymbols);
        const prevSymbol = seedSymbolForWindow(s.layout, id, activeCell, s.groupSymbols);
        const windows = s.layout.windows.map((w) => {
          if (w.id !== id) return w;
          if (link !== null && isPinnableWindow(w) && w.symbol !== undefined) return withOptional({ ...w, link }, "symbol", null);
          if (isChartWindow(w) && targetGroupSymbol !== null) return chartWithSymbol({ ...w, link }, targetGroupSymbol);
          return { ...w, link };
        });
        const nextLastUsedLink = resolveLastUsedLink(windows, link, s.lastUsedLink);
        const unlockOnLinkChange = s.lockedWindows.includes(id);
        let groupSymbols = pruneGroupSymbols(windows, s.groupSymbols);
        if (link !== null && isFollowsWindow(target)) {
          const resolved = targetGroupSymbol ?? prevSymbol;
          if (resolved !== null && groupSymbols[link] !== resolved) {
            groupSymbols = { ...groupSymbols, [link]: resolved };
          }
        }
        return {
          ...(nextLastUsedLink === s.lastUsedLink ? {} : { lastUsedLink: nextLastUsedLink }),
          ...(unlockOnLinkChange ? { lockedWindows: s.lockedWindows.filter((w) => w !== id) } : {}),
          groupSymbols,
          layout: { ...s.layout, windows },
          dirty: true,
          hasDraft: true,
          revision: s.revision + 1,
        };
      });
    },
    setWindowWatchGrid: (id, grid) => patchWindows((w) => (w.id === id ? patchWatchGridWindow(w, grid) : w)),
    setWindowScreen: (id, screen) => patchWindows((w) => (w.id === id && w.kind === "screener" ? withOptional(w, "screen", screen) : w)),
    setWindowRanking: (id, ranking) => patchWindows((w) => (w.id === id && w.kind === "ranking" ? { ...w, ranking } : w)),
    setWindowSimilar: (id, patch) => patchWindows((w) => (w.id === id ? patchSimilarWindow(w, patch) : w)),
    setWindowIndexIntraday: (id, patch) => patchWindows((w) => (w.id === id ? patchIndexIntradayWindow(w, patch) : w)),
    setInvestorsView: (id, view) => patchWindows((w) => (w.id === id ? patchInvestorsWindow(w, view) : w)),
    setNewsScope: (id, scope) => patchWindows((w) => (w.id === id ? patchNewsWindow(w, scope) : w)),
    setWindowTapeMatrix: (id, patch) =>
      patchWindows((w) => {
        if (w.id !== id || w.kind !== "tape_matrix") return w;
        const next = patchTapeMatrixFields(w, patch);
        if (!next.changed) return w;
        const { changed: _changed, ...fields } = next;
        return { id: w.id, link: w.link, kind: "tape_matrix", ...fields };
      }),
    addTapeMatrixSymbol: (id, code, venue) => {
      const target = get().layout.windows.find((w) => w.id === id);
      if (!target || target.kind !== "tape_matrix") return "invalid";
      const outcome = addSymbolToTapeMatrixFields(target, code, venue);
      if (outcome.result !== "added" || outcome.grid === undefined) return outcome.result;
      get().setWindowTapeMatrix(id, { grid: outcome.grid });
      return "added";
    },
    setBrokersView: (id, view) => patchWindows((w) => (w.id === id && w.kind === "brokers" ? withOptional(w, "view", view === "board" ? null : view) : w)),
    setBrokersCards: (id, cards) => patchWindows((w) => (w.id === id && w.kind === "brokers" ? withOptional(w, "cards", cards === "both" ? null : cards) : w)),
    setTradesFigure: (id, figure) => patchWindows((w) => (w.id === id && w.kind === "trades" ? withOptional(w, "figure", figure === "strength" ? null : figure) : w)),
    setProgramNetUnit: (id, unit) => patchWindows((w) => (w.id === id && w.kind === "program" ? withOptional(w, "unit", unit === "qty" ? null : unit) : w)),
    setBrokersBoardScope: (id, scope) => patchWindows((w) => (w.id === id && w.kind === "brokers" ? withOptional(w, "boardScope", scope === "top" ? null : scope) : w)),
    pinSymbol: (id, code) => {
      const win = get().layout.windows.find((w) => w.id === id);
      if (!win || !isPinnableWindow(win) || (code !== null && isIndexCode(code))) return;
      setPinnableSymbol(id, code);
      set((s) => {
        const shouldLock = code !== null && win.link !== null;
        if (!shouldLock) return s.lockedWindows.includes(id) ? { lockedWindows: s.lockedWindows.filter((w) => w !== id) } : s;
        return s.lockedWindows.includes(id) ? s : { lockedWindows: [...s.lockedWindows, id] };
      });
    },
    setPeriod: (cellId, period) => patchCell(cellId, (c) => switchCellPeriod(c, period, useUiStore.getState().prefs.chartPeriodTemplates), "quiet"),
    setStyle: (cellId, style) => patchSetting(cellId, "style", style),
    setScale: (cellId, scale) => patchSetting(cellId, "scale", scale),
    setVisibleBars: (cellId, n) => patchSetting(cellId, "visibleBars", n),
    setRightOffset: (cellId, n) => patchSetting(cellId, "rightOffset", n),
    setShowExtremes: (cellId, on) => patchSetting(cellId, "showExtremes", on),
    setShowLegend: (cellId, on) => patchSetting(cellId, "showLegend", on),
    setShowOhlcChange: (cellId, on) => patchSetting(cellId, "showOhlcChange", on),
    setExtremeBasis: (cellId, basis) => patchSetting(cellId, "extremeBasis", basis),
    setShowDaySeparators: (cellId, on) => patchSetting(cellId, "showDaySeparators", on),
    setShowHorzGrid: (cellId, on) => patchSetting(cellId, "showHorzGrid", on),
    setShowVertGrid: (cellId, on) => patchSetting(cellId, "showVertGrid", on),
    setRegularHoursOnly: (cellId, on) => patchSetting(cellId, "regularHoursOnly", on),
    setCandlesOnTop: (cellId, on) => patchSetting(cellId, "candlesOnTop", on),
    setScalePriceOnly: (cellId, on) => patchSetting(cellId, "scalePriceOnly", on),
    setDayLevels: (cellId, dayLevels) =>
      patchSettings(cellId, (s) => (sameDayLevels(s.dayLevels, dayLevels) ? s : { ...s, dayLevels })),
    setPriceLine: (cellId, priceLine) =>
      patchSettings(cellId, (s) => (samePriceLine(s.priceLine, priceLine) ? s : { ...s, priceLine })),
    setChartSettings: (cellId, settings) => patchSettings(cellId, () => settings),
    patchPeriodSettings: (cellId, profile, update) =>
      patchCell(cellId, (c) => {
        if (periodProfileOf(c.period) === profile) {
          const current = extractPeriodSettings(c.chartSettings);
          const next = update(current);
          return next === current ? c : { ...c, chartSettings: applyPeriodSettings(c.chartSettings, next) };
        }
        const templates = useUiStore.getState().prefs.chartPeriodTemplates;
        const current = c.settingsByPeriod?.[profile] ?? defaultPeriodSettings(profile, templates);
        const next = update(current);
        if (next === current) return c;
        return withSettingsByPeriod(c, { ...c.settingsByPeriod, [profile]: next });
      }),
    applyPeriodSettingsToAll: (sourceCellId, scope = "all") => {
      const state = get();
      const charts = chartWindows(state.layout);
      const source = charts.find((c) => c.id === sourceCellId);
      if (!source) return null;
      const profile = periodProfileOf(source.period);
      const applied = extractPeriodSettings(source.chartSettings);
      const templates = useUiStore.getState().prefs.chartPeriodTemplates;
      const currentTemplate = templates[profile];
      const previousTemplate = currentTemplate ? structuredClone(currentTemplate) : undefined;
      const cells = new Map<WindowId, PeriodChartSettings | undefined>();
      for (const chart of charts) {
        const previous = periodProfileOf(chart.period) === profile
          ? extractPeriodSettings(chart.chartSettings)
          : chart.settingsByPeriod?.[profile];
        cells.set(chart.id, previous ? structuredClone(previous) : undefined);
      }
      const nextTemplate = mergePeriodSettings(defaultPeriodSettings(profile, templates), applied, scope);
      useUiStore.getState().setChartPeriodTemplate(profile, nextTemplate);
      patchWindows((w) => applyPeriodSettingsToWindow(w, profile, applied, templates, scope));
      return {
        profile,
        scope,
        appliedCount: charts.length,
        snapshot: {
          layoutId: state.layout.id,
          session: state.session,
          profile,
          previousTemplate,
          cells,
        },
      };
    },
    restorePeriodSettingsBatch: (snapshot) => {
      const state = get();
      if (state.layout.id !== snapshot.layoutId || state.session !== snapshot.session) return;
      useUiStore.getState().setChartPeriodTemplate(snapshot.profile, snapshot.previousTemplate);
      patchWindows((w) => restorePeriodSettingsOnWindow(w, snapshot));
    },
    addIndicator: (cellId, spec, style, placement) => {
      let added: string | null = null;
      patchSettings(cellId, (s) => {
        const next = edit.addIndicator(s, spec, style, undefined, placement);
        added = next.id;
        return next.settings;
      });
      return added;
    },
    updateIndicator: (cellId, id, patch) => patchSettings(cellId, (s) => edit.updateIndicator(s, id, patch)),
    setIndicatorPlacement: (cellId, id, placement, panel, at) => patchSettings(cellId, (s) => edit.setIndicatorPlacement(s, id, placement, panel, at)),
    removeIndicator: (cellId, id) => patchSettings(cellId, (s) => edit.removeIndicator(s, id)),
    movePanel: (cellId, panelId, step) => patchSettings(cellId, (s) => edit.movePanel(s, panelId, step)),
    reorderPanel: (cellId, panelId, insertAt) => patchSettings(cellId, (s) => edit.reorderPanel(s, panelId, insertAt)),
    reorderPriceIndicator: (cellId, indicatorId, place) => patchSettings(cellId, (s) => edit.reorderPriceIndicator(s, indicatorId, place)),
    mergeIndicatorIntoPanel: (cellId, indicatorId, targetPanelId) => patchSettings(cellId, (s) => edit.mergeIndicatorIntoPanel(s, indicatorId, targetPanelId)),
    splitIndicatorToNewPanel: (cellId, indicatorId, insertAt) => patchSettings(cellId, (s) => edit.splitIndicatorToNewPanel(s, indicatorId, insertAt)),
    setIndicatorAxis: (cellId, indicatorId, axis) => patchSettings(cellId, (s) => edit.setIndicatorAxis(s, indicatorId, axis)),
    takeRightAxis: (cellId, indicatorId) => patchSettings(cellId, (s) => edit.takeRightAxis(s, indicatorId)),
    togglePanel: (cellId, panelId) => patchSettings(cellId, (s) => edit.togglePanel(s, panelId)),
    setPanelStretches: (cellId, stretches) => patchSettings(cellId, (s) => edit.setPanelStretches(s, stretches)),
    addCompare: (cellId, code) => patchCell(cellId, (c) => {
      const chartSettings = edit.addCompare(c.chartSettings, code, c.symbol);
      return chartSettings === c.chartSettings ? c : { ...c, chartSettings };
    }),
    removeCompare: (cellId, code) => patchSettings(cellId, (s) => edit.removeCompare(s, code)),
  };
});

export const useCell = (cellId: WindowId): ChartWindowState => useLayoutStore((s) => chartWindow(s.layout, cellId));

useLayoutStore.subscribe((state, previous) => {
  if (state.layout !== previous.layout || state.dockOrigins !== previous.dockOrigins) writeDockOrigins(state.layout, state.dockOrigins);
  if ((state.layout !== previous.layout || state.groupSymbols !== previous.groupSymbols) && usePersistStore.getState().phase.kind !== "offline") {
    writeGroupSymbols(state.layout, state.groupSymbols);
  }
  if (state.layout !== previous.layout && usePersistStore.getState().phase.kind !== "offline") {
    writeBrokerBoardScopes(state.layout);
  }
  if (state.lastUsedLink !== previous.lastUsedLink || state.session !== previous.session) {
    if (state.lastUsedLink !== null) writeLastLink(state.lastUsedLink);
    else clearLastLink();
  }
});

setListOwnerPreserver((owner, touched) => {
  const { windows } = useLayoutStore.getState().layout;
  const list = windows.find((w) => w.id === owner);
  const target = windows.find((w) => w.id === touched);
  return target?.kind === "chart" && list !== undefined && list.link !== null && list.link === target.link;
});

onWindowTouch((id) => {
  const state = useLayoutStore.getState();
  const link = state.layout.windows.find((w) => w.id === id)?.link ?? null;
  const nextLastUsedLink = resolveLastUsedLink(state.layout.windows, link, state.lastUsedLink);
  if (nextLastUsedLink !== state.lastUsedLink) {
    useLayoutStore.setState({ lastUsedLink: nextLastUsedLink });
  }
});
