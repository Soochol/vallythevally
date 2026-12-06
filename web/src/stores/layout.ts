import { create } from "zustand";
import type { IndexIntradayView } from "../api/generated/IndexIntradayView";
import type { IndexSeries } from "../api/generated/IndexSeries";
import type { InvestorPeriod } from "../api/generated/InvestorPeriod";
import type { InvestorPreset } from "../api/generated/InvestorPreset";
import type { InvestorView } from "../api/generated/InvestorView";
import type { InvestorViewUnit } from "../api/generated/InvestorViewUnit";
import type { LayoutSync } from "../api/generated/LayoutSync";
import type { LayoutWindow } from "../api/generated/LayoutWindow";
import type { LinkColor } from "../api/generated/LinkColor";
import type { Period } from "../api/generated/Period";
import type { Ranking } from "../api/generated/Ranking";
import type { SimilarLastRef } from "../api/generated/SimilarLastRef";
import type { SimilarWindowFilters } from "../api/generated/SimilarWindowFilters";
import type { TapeMatrixCols } from "../api/generated/TapeMatrixCols";
import type { TapeMatrixDepth } from "../api/generated/TapeMatrixDepth";
import type { TapeMatrixShow } from "../api/generated/TapeMatrixShow";
import type { Venue } from "../api/generated/Venue";
import type { WatchArrange } from "../api/generated/WatchArrange";
import type { WatchColumnCount } from "../api/generated/WatchColumnCount";
import type { WatchView } from "../api/generated/WatchView";
import type { IndicatorSpec, Placement as IndicatorPlacement } from "../chart/indicators/kinds";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { clearLastLink, readLastLink, writeLastLink } from "../persist/lastLink";
import * as edit from "../chart/settings";
import {
  applyPeriodSettings,
  type ChartSettings,
  type ChartStyle,
  DEFAULT_CHART_SETTINGS,
  DEFAULT_PERIOD_CHART_SETTINGS,
  type ExtremeBasis,
  extractPeriodSettings,
  type IndicatorAxis,
  type IndicatorConfig,
  mergePeriodSettings,
  type Panel,
  PERIOD_PROFILES,
  type PeriodApplyScope,
  type PeriodChartSettings,
  type PeriodProfile,
  periodProfileOf,
  type PeriodSettingsMap,
  type PriceScale,
  samePeriodSettings,
} from "../chart/settings";
import { bringToFront, fitCanvas } from "../layout/canvas/arrange";
import type { Area } from "../layout/canvas/geometry";
import { attachFloat, closeDockWindow, frontFloat, reconcileOrigins, type DockOrigins } from "../layout/dock/floats";
import { fitDock, type WindowList } from "../layout/dock/fit";
import type { Size } from "../layout/dock/geometry";
import { placeBeside } from "../layout/dock/split";
import { findGroup, groupOfWindow, putTab, selectTab } from "../layout/dock/tree";
import { defaultRanking } from "../layout/ranking";
import { canCreateWindow, isLadderKind, MAX_WINDOWS, windowId, WINDOW_KINDS, type WindowId, type WindowIdentity, type WindowRef } from "../layout/kinds";
import type { CanvasPlacement, DockPlacement, Placement } from "../layout/placement";
import { isIndexCode } from "../lib/symbol";
import type { BrokerBoardScope, BrokerCards, BrokerView } from "../features/brokers/prefs";
import { normalizeIndexIntradayView, normalizeIndexSeries, sameIndexIntradayView, sameIndexSeries } from "../features/index-intraday/series";
import { addSymbolToTapeMatrixFields, patchTapeMatrixFields, type TapeMatrixAddResult, type TapeMatrixWindowPatch } from "../features/tape-matrix/tapeMatrixConfig";
import type { Density } from "../persist/density";
import { hydrateBrokerBoardScopes, writeBrokerBoardScopes } from "../persist/brokerBoardScopes";
import { readDockOrigins, writeDockOrigins } from "../persist/dockOrigins";
import { writeGroupSymbols, type GroupSymbols } from "../persist/groupSymbols";
import { onWindowTouch } from "./activeWindow";
import {
  alignLinks,
  chartNumber,
  chartWindow,
  chartWindows,
  chartWithSymbol,
  DEFAULT_LINK_COLOR,
  groupSymbolForLink,
  hasChartInLink,
  isChartWindow,
  isFollowsWindow,
  isPinnableWindow,
  isWindowLocked,
  linkedWindowCount,
  linkedWindowSymbol,
  linkLabel,
  pruneGroupSymbols,
  resolveNewWindowLink,
  seedGroupSymbols,
  seedSymbolForWindow,
  watchedSymbol,
} from "./layoutLinks";
import { usePersistStore } from "./persist";
import { ladderDensity, useUiStore } from "./ui";
import { reclaimWindow, swapReclaimedWindow, type ReclaimedWindow } from "./windowReclaim";

export {
  alignLinks,
  chartNumber,
  chartWindow,
  chartWindows,
  DEFAULT_LINK_COLOR,
  groupSymbolForLink,
  hasChartInLink,
  isChartWindow,
  isFollowsWindow,
  isPinnableWindow,
  isWindowLocked,
  linkedWindowCount,
  linkedWindowSymbol,
  linkLabel,
  seedSymbolForWindow,
  watchedSymbol,
};
export type { GroupSymbols, ReclaimedWindow };

type ChartWindowWire = Extract<LayoutWindow, { kind: "chart" }>;
export type OtherWindowKind = Exclude<LayoutWindow, { kind: "chart" }>["kind"];

export type ChartWindowState = Omit<ChartWindowWire, "id" | "chartSettings" | "venue"> & {
  id: WindowId;
  chartSettings: ChartSettings;
  settingsByPeriod?: PeriodSettingsMap;
};

export interface PeriodApplyAllSnapshot {
  readonly layoutId: string;
  readonly session: number;
  readonly profile: PeriodProfile;
  readonly previousTemplate: PeriodChartSettings | undefined;
  readonly cells: ReadonlyMap<WindowId, PeriodChartSettings | undefined>;
}

export interface PeriodApplyAllResult {
  readonly profile: PeriodProfile;
  readonly scope: PeriodApplyScope;
  readonly appliedCount: number;
  readonly snapshot: PeriodApplyAllSnapshot;
}
export type WatchlistWindowState = { id: WindowId; link: LinkColor | null; kind: "watchlist"; list?: string; view?: WatchView };
export type { WatchArrange, WatchColumnCount, WatchView };

export const DEFAULT_WATCH_VIEW: WatchView = { arrange: "flow", columns: 1 };

export function isWatchView(value: unknown): value is WatchView {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!("arrange" in value) || !("columns" in value)) return false;
  const validArrange = value.arrange === "flow" || value.arrange === "board";
  const validColumns = value.columns === 1 || value.columns === 2 || value.columns === 3 || value.columns === 4 || value.columns === "auto";
  return validArrange && validColumns;
}

export function isDefaultWatchView(view: WatchView): boolean {
  return view.arrange === DEFAULT_WATCH_VIEW.arrange && view.columns === DEFAULT_WATCH_VIEW.columns;
}

export function normalizeWatchView(view: WatchView | null | undefined): WatchView | undefined {
  if (view === null || view === undefined || isDefaultWatchView(view)) return undefined;
  return { arrange: view.arrange, columns: view.columns };
}
export type ScreenerWindowState = { id: WindowId; link: LinkColor | null; kind: "screener"; screen?: string };
export type { BrokerBoardScope, BrokerCards, BrokerView };
export type PinnableKind = "trades" | "book" | "program" | "premarket";
export type PinnableWindowState = { id: WindowId; link: LinkColor | null; kind: PinnableKind; symbol?: SymbolCode };
export type BrokersWindowState = { id: WindowId; link: LinkColor | null; kind: "brokers"; symbol?: SymbolCode; view?: BrokerView; cards?: BrokerCards; boardScope?: BrokerBoardScope };
export type OrderWindowState = { id: WindowId; link: LinkColor | null; kind: "order"; venue: Venue; symbol?: SymbolCode };
export type RankingWindowState = { id: WindowId; link: LinkColor | null; kind: "ranking"; ranking: Ranking };
export type SimilarWindowState = { id: WindowId; link: LinkColor | null; kind: "similar"; lastRef?: SimilarLastRef; filters?: SimilarWindowFilters };
export type IndexIntradayWindowState = { id: WindowId; link: LinkColor | null; kind: "index_intraday"; series?: IndexSeries[]; view?: IndexIntradayView };
export type InvestorsWindowState = { id: WindowId; link: LinkColor | null; kind: "investors"; view?: InvestorView };
export type { InvestorPeriod, InvestorPreset, InvestorView, InvestorViewUnit };

export const DEFAULT_INVESTOR_VIEW: InvestorView = { unit: "eok", preset: "auto", period: "d20" };

export function isInvestorView(value: unknown): value is InvestorView {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!("unit" in value) || !("preset" in value) || !("period" in value)) return false;
  const validUnit = value.unit === "eok" || value.unit === "million" || value.unit === "shares";
  const validPreset = value.preset === "auto" || value.preset === "summary" || value.preset === "major" || value.preset === "all";
  const validPeriod = value.period === "d5" || value.period === "d20" || value.period === "d60";
  return validUnit && validPreset && validPeriod;
}

export function isDefaultInvestorView(view: InvestorView): boolean {
  return (
    view.unit === DEFAULT_INVESTOR_VIEW.unit &&
    view.preset === DEFAULT_INVESTOR_VIEW.preset &&
    view.period === DEFAULT_INVESTOR_VIEW.period
  );
}

export function normalizeInvestorView(view: InvestorView | null | undefined): InvestorView | undefined {
  if (view === null || view === undefined || isDefaultInvestorView(view)) return undefined;
  return { unit: view.unit, preset: view.preset, period: view.period };
}

export type TapeMatrixWindowState = { id: WindowId; link: LinkColor | null; kind: "tape_matrix"; symbols?: SymbolCode[]; cols?: TapeMatrixCols; depth?: TapeMatrixDepth; show?: TapeMatrixShow };
export type OtherWindowState = { id: WindowId; link: LinkColor | null; kind: "indicators" | "scanner" | "themes" | "whale" } | WatchlistWindowState | ScreenerWindowState | PinnableWindowState | BrokersWindowState | OrderWindowState | RankingWindowState | SimilarWindowState | IndexIntradayWindowState | InvestorsWindowState | TapeMatrixWindowState;

export const DEFAULT_ORDER_VENUE: Venue = "krx";

export interface NewWindowOptions {
  link?: LinkColor | null;
  activeWindow?: WindowId | null;
}

export function blankWindow(id: WindowId, kind: OtherWindowKind, venue: Venue, link: LinkColor | null = null): OtherWindowState {
  const effectiveLink = WINDOW_KINDS[kind].link === "none" ? null : link;
  if (kind === "order") return { id, link: effectiveLink, kind, venue: DEFAULT_ORDER_VENUE };
  if (kind === "ranking") return { id, link: effectiveLink, kind, ranking: defaultRanking(venue) };
  return { id, link: effectiveLink, kind };
}

export type WindowState = ChartWindowState | OtherWindowState;

export type EditableLayout = { id: string; name: string; sync: LayoutSync; windows: WindowState[]; placement: Placement };

export function windowName(windows: readonly WindowIdentity[], window: WindowIdentity): string {
  const { name } = WINDOW_KINDS[window.kind];
  const sameKind = windows.filter((w) => w.kind === window.kind);
  return sameKind.length > 1 ? `${name} ${sameKind.findIndex((w) => w.id === window.id) + 1}` : name;
}

export const useWindowName = (window: WindowIdentity): string => useLayoutStore((s) => windowName(s.layout.windows, window));

export function windowRefs(windows: readonly WindowState[], density: Density = ladderDensity()): WindowList {
  const [first, ...rest] = windows.map(({ id, kind }): WindowRef => ({ id, kind, ladderDensity: isLadderKind(kind) ? density : undefined }));
  if (!first) throw new Error("창이 없는 레이아웃은 배치할 수 없습니다");
  return [first, ...rest];
}

export const fittedDock = (layout: EditableLayout): DockPlacement => fitDock(layout.placement.dock, windowRefs(layout.windows));

export type SymbolTarget = Pick<SymbolInfo, "code"> & { name?: string };
export type SymbolChange = { changed: WindowId[]; notice: string | null };

function freeWindowId(windows: readonly WindowState[], kind: OtherWindowKind): WindowId {
  const used = new Set<string>(windows.map((w) => w.id));
  let n = 1;
  while (used.has(n === 1 ? kind : `${kind}-${n}`)) n += 1;
  return windowId(n === 1 ? kind : `${kind}-${n}`);
}

function freeChartId(windows: readonly WindowState[]): WindowId {
  const used = new Set<string>(windows.map((w) => w.id));
  for (;;) {
    const id = `chart-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    if (!used.has(id)) return windowId(id);
  }
}

export const ARRANGEMENT_STEPS = 20;
export type Arrangement = Pick<EditableLayout, "windows" | "placement">;
export type ArrangementStep = { id: number; before: Arrangement; dockOrigins: DockOrigins; groupSymbols: GroupSymbols; reclaimed?: ReclaimedWindow };
export type DockRoom = { area: Size; gap: number };

let lastStepId = 0;


function withOptional<W, K extends string>(w: W, key: K, value: string | null): W {
  if ((w as Record<string, unknown>)[key] === (value ?? undefined)) return w;
  const { [key]: _old, ...rest } = w as Record<string, unknown>;
  return (value === null ? rest : { ...rest, [key]: value }) as W;
}

export const DEFAULT_LAYOUT_ID = "01900000-0000-7000-8000-000000000001";
export const DEFAULT_LAYOUT: EditableLayout = {
  id: DEFAULT_LAYOUT_ID,
  name: "기본",
  sync: { crosshair: true, scroll: true, crosshairScope: "all" },
  windows: [
    { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: DEFAULT_CHART_SETTINGS },
    { id: windowId("watchlist"), link: "a", kind: "watchlist" },
    { id: windowId("screener"), link: "a", kind: "screener" },
  ],
  placement: { v: 1, dock: null, canvas: null },
};

interface LayoutState {
  layout: EditableLayout;
  revision: number;
  session: number;
  steps: readonly ArrangementStep[];
  redos: readonly ArrangementStep[];
  dockOrigins: DockOrigins;
  lastUsedLink: LinkColor | null;
  groupSymbols: GroupSymbols;
  lockedWindows: readonly WindowId[];
  commitDock(edit: { session: number; expected: DockPlacement | null; next: DockPlacement }): boolean;
  attachFloat(window: WindowId): void;
  workspaceArea: Size | null;
  setWorkspaceArea(area: Size | null): void;
  canvasArea: Area | null;
  setCanvasArea(area: Area | null): void;
  settlePlacement(placement: Placement, options?: { dirty?: boolean }): void;
  reshapePlacements(reshape: (arrangement: Arrangement) => Placement): void;
  commitCanvas(edit: { session: number; expected: CanvasPlacement; next: CanvasPlacement }): boolean;
  load(layout: EditableLayout): void;
  rename(name: string): void;
  arrange(next: Arrangement): void;
  undoArrangement(): void;
  redoArrangement(): void;
  setDock(dock: DockPlacement): void;
  settleDock(dock: DockPlacement): void;
  selectTab(window: WindowId): void;
  showWindow(kind: OtherWindowKind, targetGroup?: string, options?: NewWindowOptions): void;
  openWindow(kind: OtherWindowKind, targetGroup?: string, options?: NewWindowOptions): WindowId | null;
  duplicateWindow(window: WindowId): WindowId | null;
  addChart(from: WindowId, room: DockRoom | null, targetGroup?: string, options?: NewWindowOptions): WindowId | null;
  closeWindow(id: WindowId, replacement?: WindowId): boolean;
  setSymbol(cellId: WindowId, target: SymbolTarget): SymbolChange;
  setWindowSymbol(windowId: WindowId, target: SymbolTarget, options?: { unlock?: boolean }): SymbolChange;
  sendSymbol(sender: WindowId | null, cellId: WindowId, target: SymbolTarget): SymbolChange;
  sendSymbolToLink(link: LinkColor | null, activeCell: WindowId, target: SymbolTarget, options?: { requireChart?: boolean }): SymbolChange;
  dropSymbolOnWindow(windowId: WindowId, target: SymbolTarget): SymbolChange;
  commitInlineSymbol(windowId: WindowId, target: SymbolTarget): SymbolChange;
  toggleWindowLock(window: WindowId, activeCell: WindowId): void;
  setLink(window: WindowId, link: LinkColor | null, activeCell: WindowId): void;
  setWindowList(window: WindowId, list: string | null): void;
  setWindowWatchView(window: WindowId, view: WatchView | null): void;
  setWindowScreen(window: WindowId, screen: string | null): void;
  setWindowRanking(window: WindowId, ranking: Ranking): void;
  setWindowSimilar(window: WindowId, patch: { lastRef?: SimilarLastRef | null; filters?: SimilarWindowFilters | null }): void;
  setWindowIndexIntraday(window: WindowId, patch: { series?: readonly IndexSeries[] | null; view?: IndexIntradayView | null }): void;
  setInvestorsView(window: WindowId, view: InvestorView | null): void;
  setWindowTapeMatrix(window: WindowId, patch: TapeMatrixWindowPatch): void;
  addTapeMatrixSymbol(window: WindowId, code: SymbolCode): TapeMatrixAddResult;
  setBrokersView(window: WindowId, view: BrokerView): void;
  setBrokersCards(window: WindowId, cards: BrokerCards): void;
  setBrokersBoardScope(window: WindowId, scope: BrokerBoardScope): void;
  pinSymbol(window: WindowId, code: SymbolCode | null): void;
  setPeriod(cellId: WindowId, p: Period): void;
  setStyle(cellId: WindowId, s: ChartStyle): void;
  setScale(cellId: WindowId, s: PriceScale): void;
  setVisibleBars(cellId: WindowId, n: number | null): void;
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
  setChartSettings(cellId: WindowId, settings: ChartSettings): void;
  patchPeriodSettings(cellId: WindowId, profile: PeriodProfile, edit: (settings: PeriodChartSettings) => PeriodChartSettings): void;
  applyPeriodSettingsToAll(sourceCellId: WindowId, scope?: PeriodApplyScope): PeriodApplyAllResult | null;
  restorePeriodSettingsBatch(snapshot: PeriodApplyAllSnapshot): void;
  addIndicator(cellId: WindowId, spec: IndicatorSpec, style: IndicatorConfig["style"], placement?: IndicatorPlacement): string | null;
  updateIndicator(cellId: WindowId, id: string, patch: Partial<Pick<IndicatorConfig, "spec" | "style" | "visible">>): void;
  setIndicatorPlacement(cellId: WindowId, id: string, placement: IndicatorPlacement, panel?: Panel, at?: number): void;
  removeIndicator(cellId: WindowId, id: string): void;
  movePanel(cellId: WindowId, panelId: string, step: -1 | 1): void;
  reorderPanel(cellId: WindowId, panelId: string, insertAt: number): void;
  mergeIndicatorIntoPanel(cellId: WindowId, indicatorId: string, targetPanelId: "price" | Panel["id"]): void;
  splitIndicatorToNewPanel(cellId: WindowId, indicatorId: string, insertAt: number): void;
  setIndicatorAxis(cellId: WindowId, indicatorId: string, axis: IndicatorAxis): void;
  togglePanel(cellId: WindowId, panelId: string): void;
  setPanelStretches(cellId: WindowId, stretches: readonly Panel["stretch"][]): void;
  addCompare(cellId: WindowId, code: SymbolCode): void;
  removeCompare(cellId: WindowId, code: SymbolCode): void;
}

function withSettingsByPeriod(cell: ChartWindowState, nextMap: PeriodSettingsMap): ChartWindowState {
  const { settingsByPeriod: _old, ...rest } = cell;
  return Object.keys(nextMap).length > 0 ? { ...rest, settingsByPeriod: nextMap } : rest;
}

function cloneOtherSlots(
  source: PeriodSettingsMap | undefined,
  activeProfile: PeriodProfile,
  templates: PeriodSettingsMap,
): PeriodSettingsMap | undefined {
  if (!source) return undefined;
  const next: PeriodSettingsMap = {};
  for (const key of PERIOD_PROFILES) {
    const value = source[key];
    if (key === activeProfile || value === undefined || templates[key] !== undefined) continue;
    next[key] = structuredClone(value);
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function switchCellPeriod(cell: ChartWindowState, period: Period, templates: PeriodSettingsMap): ChartWindowState {
  if (cell.period === period) return cell;
  const prevProfile = periodProfileOf(cell.period);
  const nextProfile = periodProfileOf(period);
  if (prevProfile === nextProfile) return { ...cell, period };
  const prevCurrent = extractPeriodSettings(cell.chartSettings);
  const prevTemplate = templates[prevProfile];
  const nextMap: PeriodSettingsMap = { ...cell.settingsByPeriod };
  const nextTarget = nextMap[nextProfile] ?? templates[nextProfile] ?? DEFAULT_PERIOD_CHART_SETTINGS;
  delete nextMap[nextProfile];
  const keepPrev = !samePeriodSettings(prevCurrent, DEFAULT_PERIOD_CHART_SETTINGS)
    || (prevTemplate !== undefined && !samePeriodSettings(prevCurrent, prevTemplate));
  if (keepPrev) {
    nextMap[prevProfile] = prevCurrent;
  }
  const nextChartSettings = applyPeriodSettings(cell.chartSettings, nextTarget);
  return withSettingsByPeriod({ ...cell, period, chartSettings: nextChartSettings }, nextMap);
}

function returnTo(s: Pick<LayoutState, "layout" | "revision" | "groupSymbols" | "lastUsedLink">, step: ArrangementStep) {
  const current = new Map(s.layout.windows.map((w) => [w.id, w]));
  const leaders = new Map<LinkColor, ChartWindowState>();
  for (const chart of chartWindows(s.layout)) if (chart.link !== null && !leaders.has(chart.link)) leaders.set(chart.link, chart);
  const restore = (w: WindowState): WindowState => {
    const leader = isChartWindow(w) && w.link !== null ? leaders.get(w.link) : undefined;
    return leader && isChartWindow(w) ? chartWithSymbol(w, leader.symbol) : w;
  };
  const survivingChartLinks = new Set<LinkColor>();
  const restoredLinks = new Set<LinkColor>();
  const windows = step.before.windows.map((w) => {
    const existing = current.get(w.id);
    if (existing) {
      if (isChartWindow(existing) && existing.link !== null) survivingChartLinks.add(existing.link);
      return existing;
    }
    const restored = restore(w);
    if (restored.link !== null && isFollowsWindow(restored)) restoredLinks.add(restored.link);
    return restored;
  });
  const groupSymbols: GroupSymbols = { ...s.groupSymbols };
  for (const link of restoredLinks) {
    if (groupSymbols[link] === undefined && !survivingChartLinks.has(link) && step.groupSymbols[link] !== undefined) {
      groupSymbols[link] = step.groupSymbols[link];
    }
  }
  const validLastUsedLink = (windows: readonly WindowState[], link: LinkColor | null): LinkColor | null =>
    link !== null && hasChartInLink(windows, link) ? link : null;
  return { dockOrigins: step.dockOrigins, groupSymbols: pruneGroupSymbols(windows, groupSymbols), lastUsedLink: validLastUsedLink(windows, s.lastUsedLink), layout: { ...s.layout, windows, placement: step.before.placement }, revision: s.revision + 1 };
}

const withReclaimed = (step: ArrangementStep, reclaimed: ReclaimedWindow | undefined): ArrangementStep => (reclaimed ? { ...step, reclaimed } : step);

export const useLayoutStore = create<LayoutState>()((set, get) => {
  const reclaimWindowId = (layoutId: string, window: string) => {
    const reclaimed = reclaimWindow(layoutId, window);
    set((s) => ({ steps: s.steps.map((step, i) => (i === s.steps.length - 1 ? withReclaimed(step, reclaimed) : step)) }));
  };
  const canvasActive = () => useUiStore.getState().prefs.layoutMode === "canvas" && get().canvasArea !== null;
  const arrangeCanvas = (windows: WindowState[], canvas: CanvasPlacement) => {
    const { layout } = get();
    if (windows === layout.windows && canvas === layout.placement.canvas) return;
    arrange({ windows, placement: { ...layout.placement, canvas } });
  };
  const settle = (dock: DockPlacement) =>
    set((s) => (dock === s.layout.placement.dock ? s : { dockOrigins: reconcileOrigins(s.layout.placement.dock, dock, s.dockOrigins), layout: { ...s.layout, placement: { ...s.layout.placement, dock } }, revision: s.revision + 1 }));
  const arrange = ({ windows, placement }: Arrangement) =>
    set((s) => {
      if (windows === s.layout.windows && placement === s.layout.placement) return s;
      const step = { id: ++lastStepId, dockOrigins: s.dockOrigins, groupSymbols: s.groupSymbols, before: { windows: s.layout.windows, placement: s.layout.placement } };
      const lastUsedLink = s.lastUsedLink !== null && hasChartInLink(windows, s.lastUsedLink) ? s.lastUsedLink : null;
      return { dockOrigins: reconcileOrigins(fittedDock(s.layout), placement.dock, s.dockOrigins), groupSymbols: pruneGroupSymbols(windows, s.groupSymbols), lastUsedLink, layout: { ...s.layout, windows, placement }, steps: [...s.steps, step].slice(-ARRANGEMENT_STEPS), redos: [], revision: s.revision + 1 };
    });
  const arrangeDock = (windows: WindowState[], dock: DockPlacement) => {
    const { layout } = get();
    if (windows === layout.windows && dock === layout.placement.dock) return;
    arrange({ windows, placement: { ...layout.placement, dock } });
  };
  const patchWindows = (f: (w: WindowState) => WindowState) =>
    set((s) => {
      const windows = s.layout.windows.map(f);
      if (windows.every((w, i) => w === s.layout.windows[i])) return s;
      return { layout: { ...s.layout, windows }, revision: s.revision + 1 };
    });
  const patchCell = (cellId: WindowId, f: (c: ChartWindowState) => ChartWindowState) =>
    patchWindows((w) => (isChartWindow(w) && w.id === cellId ? f(w) : w));
  const setPinnableSymbol = (id: WindowId, code: SymbolCode | null) =>
    patchWindows((w) => (w.id === id && isPinnableWindow(w) ? withOptional(w, "symbol", code) : w));
  const openIn = (charts: readonly ChartWindowState[], target: SymbolTarget): SymbolChange => {
    const ids = new Set<WindowId>(charts.map((c) => c.id));
    const changed = charts.filter((c) => c.symbol !== target.code).map((c) => c.id);
    patchWindows((w) => {
      if (!isChartWindow(w) || !ids.has(w.id)) return w;
      return w.symbol === target.code ? w : { ...w, symbol: target.code };
    });
    return { changed, notice: null };
  };
  const patchSetting = <K extends "style" | "scale" | "visibleBars" | "showExtremes" | "showLegend" | "showOhlcChange" | "extremeBasis" | "showDaySeparators" | "showHorzGrid" | "showVertGrid" | "regularHoursOnly" | "candlesOnTop" | "scalePriceOnly">(cellId: WindowId, key: K, value: ChartSettings[K]) =>
    patchCell(cellId, (c) => (c.chartSettings[key] === value ? c : { ...c, chartSettings: { ...c.chartSettings, [key]: value } }));
  const patchSettings = (cellId: WindowId, f: (s: ChartSettings) => ChartSettings) =>
    patchCell(cellId, (c) => {
      const next = f(c.chartSettings);
      return next === c.chartSettings ? c : { ...c, chartSettings: next };
    });
  return {
    layout: DEFAULT_LAYOUT,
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
      if (useUiStore.getState().prefs.layoutMode !== "dock" || session !== state.session || expected !== state.layout.placement.dock) return false;
      if (next !== expected && JSON.stringify(next) !== JSON.stringify(expected ?? fittedDock(state.layout))) arrangeDock(state.layout.windows, next);
      return true;
    },
    attachFloat: (window) => {
      const state = get();
      const dock = state.layout.placement.dock;
      if (dock && useUiStore.getState().prefs.layoutMode === "dock") state.commitDock({ session: state.session, expected: dock, next: attachFloat(dock, window, state.dockOrigins.get(window), windowRefs(state.layout.windows)) });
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
      return { dockOrigins: reconcileOrigins(s.layout.placement.dock, placement.dock, s.dockOrigins), layout: { ...s.layout, placement }, steps, redos, ...(dirty ? { revision: s.revision + 1 } : {}) };
    }),
    reshapePlacements: (reshape) => set((s) => {
      const placement = reshape(s.layout);
      const reshapeStep = (step: ArrangementStep): ArrangementStep => {
        const reshaped = reshape(step.before);
        return reshaped === step.before.placement ? step : { ...step, before: { ...step.before, placement: reshaped } };
      };
      const history = { steps: s.steps.map(reshapeStep), redos: s.redos.map(reshapeStep) };
      if (placement === s.layout.placement) return history;
      return { ...history, dockOrigins: reconcileOrigins(s.layout.placement.dock, placement.dock, s.dockOrigins), layout: { ...s.layout, placement }, revision: s.revision + 1 };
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
      arrangeCanvas(state.layout.windows, next);
      return true;
    },
    load: (rawLayout) => set((s) => {
      const layout = hydrateBrokerBoardScopes(rawLayout);
      const lockedWindows = layout.windows.filter((w) => w.link !== null && isPinnableWindow(w) && w.symbol !== undefined).map((w) => w.id);
      const switching = s.session > 0 && layout.id !== s.layout.id;
      const stored = switching ? null : readLastLink();
      const lastUsedLink = stored !== null && hasChartInLink(layout.windows, stored) ? stored : null;
      return { layout, dockOrigins: readDockOrigins(layout), lastUsedLink, groupSymbols: seedGroupSymbols(layout), lockedWindows, steps: [], redos: [], session: s.session + 1 };
    }),
    rename: (name) => set((s) => s.layout.name === name ? s : { layout: { ...s.layout, name }, revision: s.revision + 1 }),
    arrange,
    undoArrangement: () => {
      const step = get().steps.at(-1);
      if (!step) return;
      const current = step.reclaimed && swapReclaimedWindow(step.reclaimed);
      set((s) => {
        const redo = withReclaimed({ id: ++lastStepId, dockOrigins: s.dockOrigins, groupSymbols: s.groupSymbols, before: { windows: s.layout.windows, placement: s.layout.placement } }, current);
        return { ...returnTo(s, step), steps: s.steps.slice(0, -1), redos: [...s.redos, redo].slice(-ARRANGEMENT_STEPS) };
      });
    },
    redoArrangement: () => {
      const redo = get().redos.at(-1);
      if (!redo) return;
      const current = redo.reclaimed && swapReclaimedWindow(redo.reclaimed);
      set((s) => {
        const step = withReclaimed({ id: ++lastStepId, dockOrigins: s.dockOrigins, groupSymbols: s.groupSymbols, before: { windows: s.layout.windows, placement: s.layout.placement } }, current);
        return { ...returnTo(s, redo), steps: [...s.steps, step].slice(-ARRANGEMENT_STEPS), redos: s.redos.slice(0, -1) };
      });
    },
    setDock: (dock) => arrangeDock(get().layout.windows, dock),
    settleDock: settle,
    selectTab: (window) => {
      const { layout, canvasArea } = get();
      if (canvasActive() && canvasArea) {
        arrangeCanvas(layout.windows, bringToFront(fitCanvas(layout.placement.canvas, windowRefs(layout.windows), canvasArea), window));
        return;
      }
      const dock = fittedDock(layout);
      if (dock.floats.some((float) => float.window === window)) arrangeDock(layout.windows, frontFloat(dock, window));
      else settle(selectTab(dock, window));
    },
    showWindow: (kind, targetGroup, options) => {
      const { windows, placement } = get().layout;
      const shown = windows.find((w) => w.kind === kind);
      if (!shown) {
        get().openWindow(kind, targetGroup, options);
        return;
      }
      const canvasArea = get().canvasArea;
      if (canvasActive() && canvasArea) {
        arrangeCanvas(windows, bringToFront(fitCanvas(placement.canvas, windowRefs(windows), canvasArea), shown.id));
        return;
      }
      const dock = fittedDock(get().layout);
      if (targetGroup && !findGroup(dock.root, targetGroup)) return;
      if (targetGroup && groupOfWindow(dock.root, shown.id)?.id !== targetGroup) arrangeDock(windows, putTab(dock, shown.id, targetGroup));
      else get().selectTab(shown.id);
    },
    openWindow: (kind, targetGroup, options) => {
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
        arrangeCanvas(next, bringToFront(fitCanvas(placement.canvas, windowRefs(next), canvasArea), id));
      } else {
        arrangeDock(next, targetGroup ? putTab(dock!, id, targetGroup) : selectTab(fitDock(placement.dock, windowRefs(next)), id));
      }
      if (link !== null && hasChartInLink(next, link)) {
        set({ lastUsedLink: link });
      }
      reclaimWindowId(get().layout.id, id);
      return id;
    },
    duplicateWindow: (window) => {
      const { layout } = get();
      const source = layout.windows.find((w) => w.id === window);
      if (!source || source.kind === "chart" || !canCreateWindow(source.kind) || canvasActive() || layout.windows.length >= MAX_WINDOWS) return null;
      if (layout.windows.filter((w) => w.kind === source.kind).length >= WINDOW_KINDS[source.kind].maxCount) return null;
      const dock = fittedDock(layout);
      const group = groupOfWindow(dock.root, window);
      if (!group) return null;
      const id = freeWindowId(layout.windows, source.kind);
      arrangeDock([...layout.windows, { ...source, id }], putTab(dock, id, group.id, group.tabs.indexOf(window) + 1));
      reclaimWindowId(layout.id, id);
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
      const sourceProfile = periodProfileOf(source.period);
      const templateForSource = templates[sourceProfile];
      const nextChartSettings = templateForSource
        ? applyPeriodSettings(source.chartSettings, templateForSource)
        : source.chartSettings;
      const nextSettingsByPeriod = cloneOtherSlots(source.settingsByPeriod, sourceProfile, templates);
      const { settingsByPeriod: _sourceByPeriod, ...sourceBase } = source;
      const link = resolveNewWindowLink(layout, "chart", lastUsedLink, groupSymbols, options?.activeWindow ?? source.id, options?.link);
      const targetGroupSymbol = link === null ? null : groupSymbolForLink(layout, link, groupSymbols);
      const id = freeChartId(layout.windows);
      const baseAdded: ChartWindowState = {
        ...sourceBase,
        id,
        link,
        chartSettings: nextChartSettings,
        ...(nextSettingsByPeriod ? { settingsByPeriod: nextSettingsByPeriod } : {}),
      };
      const added = targetGroupSymbol !== null ? chartWithSymbol(baseAdded, targetGroupSymbol) : baseAdded;
      const windows = [...layout.windows, added];
      if (useCanvas) {
        arrangeCanvas(windows, bringToFront(fitCanvas(layout.placement.canvas, windowRefs(windows), canvasArea), id));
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
      if (!closing || (isChartWindow(closing) && chartWindows(layout).length <= 1)) return false;
      const windows = layout.windows.filter((w) => w !== closing);
      const canvasArea = get().canvasArea;
      if (canvasActive() && canvasArea) {
        const canvas = fitCanvas(layout.placement.canvas, windowRefs(windows), canvasArea);
        arrangeCanvas(windows, replacement ? bringToFront(canvas, replacement) : canvas);
      } else {
        const dock = closeDockWindow(fittedDock(layout), id, windowRefs(windows));
        arrangeDock(windows, replacement ? selectTab(dock, replacement) : dock);
      }
      set((s) => (s.lockedWindows.includes(id) ? { lockedWindows: s.lockedWindows.filter((w) => w !== id) } : s));
      return true;
    },
    setSymbol: (cellId, target) => {
      const { layout, lockedWindows } = get();
      const chart = chartWindows(layout).find((w) => w.id === cellId);
      if (!chart) return { changed: [], notice: null };
      if (chart.link !== null) return get().sendSymbolToLink(chart.link, cellId, target);
      if (isWindowLocked(chart, lockedWindows)) return { changed: [], notice: "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요." };
      return openIn([chart], target);
    },
    setWindowSymbol: (id, target, options) => {
      const { layout, lockedWindows } = get();
      const win = layout.windows.find((w) => w.id === id);
      if (!win || !isFollowsWindow(win)) return { changed: [], notice: null };
      if (isWindowLocked(win, lockedWindows)) {
        if (!options?.unlock) return { changed: [], notice: "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요." };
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
    sendSymbolToLink: (link, activeCell, target, options) => {
      const { layout, lockedWindows, groupSymbols } = get();
      if (link === null) {
        const targetChart = options?.requireChart ? chartWindow(layout, activeCell) : chartWindows(layout).find((w) => w.id === activeCell);
        return targetChart ? get().setSymbol(targetChart.id, target) : { changed: [], notice: null };
      }
      const linkHasChart = hasChartInLink(layout.windows, link);
      if (options?.requireChart && !linkHasChart) {
        const fallbackChart =
          chartWindows(layout).find((w) => w.id === activeCell && w.link !== null)
          ?? chartWindows(layout).find((w) => w.link !== null)
          ?? chartWindow(layout, activeCell);
        if (!fallbackChart) return { changed: [], notice: null };
        if (fallbackChart.link !== null) return get().sendSymbolToLink(fallbackChart.link, fallbackChart.id, target, options);
        return get().setSymbol(fallbackChart.id, target);
      }
      const hasAnyInLink = layout.windows.some((w) => w.link === link && isFollowsWindow(w));
      if (!hasAnyInLink) {
        const targetChart = chartWindow(layout, activeCell);
        return targetChart ? get().setSymbol(targetChart.id, target) : { changed: [], notice: null };
      }
      const prevSymbol = groupSymbols[link];
      const nextLastUsedLink = linkHasChart ? link : get().lastUsedLink;
      if (prevSymbol !== target.code || get().lastUsedLink !== nextLastUsedLink) {
        set((s) => ({
          groupSymbols: { ...s.groupSymbols, [link]: target.code },
          ...(linkHasChart ? { lastUsedLink: link } : {}),
        }));
      }
      const charts = chartWindows(layout).filter((w) => w.link === link && !isWindowLocked(w, lockedWindows));
      if (charts.length > 0) return openIn(charts, target);
      const followers = layout.windows.filter((w) => w.link === link && isFollowsWindow(w) && !isWindowLocked(w, lockedWindows));
      return { changed: prevSymbol === target.code ? [] : followers.map((w) => w.id), notice: null };
    },
    dropSymbolOnWindow: (id, target) => {
      const { layout, lockedWindows } = get();
      const win = layout.windows.find((w) => w.id === id);
      if (!win) return { changed: [], notice: null };
      if (isWindowLocked(win, lockedWindows)) {
        return { changed: [], notice: "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요." };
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
        if (!target || WINDOW_KINDS[target.kind].link === "none") return s;
        if (target.link === link) {
          const candidate = link !== null && hasChartInLink(s.layout.windows, link) ? link : s.lastUsedLink;
          const nextLastUsedLink = candidate !== null && hasChartInLink(s.layout.windows, candidate) ? candidate : null;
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
        const candidate = link !== null && hasChartInLink(windows, link) ? link : s.lastUsedLink;
        const nextLastUsedLink = candidate !== null && hasChartInLink(windows, candidate) ? candidate : null;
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
          revision: s.revision + 1,
        };
      });
    },
    setWindowList: (id, list) => patchWindows((w) => (w.id === id && w.kind === "watchlist" ? withOptional(w, "list", list) : w)),
    setWindowWatchView: (id, view) =>
      patchWindows((w) => {
        if (w.id !== id || w.kind !== "watchlist") return w;
        const nextView = normalizeWatchView(view);
        const same =
          w.view === nextView ||
          (w.view !== undefined &&
            nextView !== undefined &&
            w.view.arrange === nextView.arrange &&
            w.view.columns === nextView.columns);
        if (same) return w;
        const { view: _old, ...rest } = w;
        return nextView === undefined ? rest : { ...rest, view: nextView };
      }),
    setWindowScreen: (id, screen) => patchWindows((w) => (w.id === id && w.kind === "screener" ? withOptional(w, "screen", screen) : w)),
    setWindowRanking: (id, ranking) => patchWindows((w) => (w.id === id && w.kind === "ranking" ? { ...w, ranking } : w)),
    setWindowSimilar: (id, patch) =>
      patchWindows((w) => {
        if (w.id !== id || w.kind !== "similar") return w;
        const nextLastRef = patch.lastRef === null ? undefined : patch.lastRef !== undefined ? patch.lastRef : w.lastRef;
        const nextFilters = patch.filters === null ? undefined : patch.filters !== undefined ? patch.filters : w.filters;
        const sameRef =
          w.lastRef === nextLastRef ||
          (w.lastRef !== undefined &&
            nextLastRef !== undefined &&
            w.lastRef.code === nextLastRef.code &&
            w.lastRef.start === nextLastRef.start &&
            w.lastRef.end === nextLastRef.end);
        const sameFilters =
          w.filters === nextFilters ||
          (w.filters !== undefined &&
            nextFilters !== undefined &&
            w.filters.align === nextFilters.align &&
            w.filters.pos === nextFilters.pos &&
            w.filters.dtw === nextFilters.dtw &&
            w.filters.vol === nextFilters.vol &&
            w.filters.slope === nextFilters.slope &&
            w.filters.slope60 === nextFilters.slope60 &&
            w.filters.barPosition === nextFilters.barPosition &&
            w.filters.dir === nextFilters.dir &&
            w.filters.period === nextFilters.period &&
            w.filters.scope === nextFilters.scope);
        if (sameRef && sameFilters) return w;
        const next: SimilarWindowState = { id: w.id, link: w.link, kind: "similar" };
        if (nextLastRef !== undefined) next.lastRef = nextLastRef;
        if (nextFilters !== undefined) next.filters = nextFilters;
        return next;
      }),
    setWindowIndexIntraday: (id, patch) =>
      patchWindows((w) => {
        if (w.id !== id || w.kind !== "index_intraday") return w;
        const nextSeries = patch.series === null ? undefined : patch.series !== undefined ? normalizeIndexSeries(patch.series) : w.series;
        const nextView = patch.view === null ? undefined : patch.view !== undefined ? normalizeIndexIntradayView(patch.view) : w.view;
        if (sameIndexSeries(w.series, nextSeries) && sameIndexIntradayView(w.view, nextView)) return w;
        const next: IndexIntradayWindowState = { id: w.id, link: w.link, kind: "index_intraday" };
        if (nextSeries !== undefined) next.series = nextSeries;
        if (nextView !== undefined) next.view = nextView;
        return next;
      }),
    setInvestorsView: (id, view) =>
      patchWindows((w) => {
        if (w.id !== id || w.kind !== "investors") return w;
        const nextView = normalizeInvestorView(view);
        const same =
          w.view === nextView ||
          (w.view !== undefined &&
            nextView !== undefined &&
            w.view.unit === nextView.unit &&
            w.view.preset === nextView.preset &&
            w.view.period === nextView.period);
        if (same) return w;
        const { view: _old, ...rest } = w;
        return nextView === undefined ? rest : { ...rest, view: nextView };
      }),
    setWindowTapeMatrix: (id, patch) =>
      patchWindows((w) => {
        if (w.id !== id || w.kind !== "tape_matrix") return w;
        const next = patchTapeMatrixFields(w, patch);
        if (!next.changed) return w;
        const { changed: _changed, ...fields } = next;
        return { id: w.id, link: w.link, kind: "tape_matrix", ...fields };
      }),
    addTapeMatrixSymbol: (id, code) => {
      const target = get().layout.windows.find((w) => w.id === id);
      if (!target || target.kind !== "tape_matrix") return "invalid";
      const outcome = addSymbolToTapeMatrixFields(target, code);
      if (outcome.result !== "added" || outcome.symbols === undefined) return outcome.result;
      get().setWindowTapeMatrix(id, { symbols: outcome.symbols });
      return "added";
    },
    setBrokersView: (id, view) => patchWindows((w) => (w.id === id && w.kind === "brokers" ? withOptional(w, "view", view === "board" ? null : view) : w)),
    setBrokersCards: (id, cards) => patchWindows((w) => (w.id === id && w.kind === "brokers" ? withOptional(w, "cards", cards === "both" ? null : cards) : w)),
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
    setPeriod: (cellId, period) => patchCell(cellId, (c) => switchCellPeriod(c, period, useUiStore.getState().prefs.chartPeriodTemplates)),
    setStyle: (cellId, style) => patchSetting(cellId, "style", style),
    setScale: (cellId, scale) => patchSetting(cellId, "scale", scale),
    setVisibleBars: (cellId, n) => patchSetting(cellId, "visibleBars", n),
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
    setChartSettings: (cellId, settings) => patchSettings(cellId, () => settings),
    patchPeriodSettings: (cellId, profile, update) =>
      patchCell(cellId, (c) => {
        if (periodProfileOf(c.period) === profile) {
          const current = extractPeriodSettings(c.chartSettings);
          const next = update(current);
          return next === current ? c : { ...c, chartSettings: applyPeriodSettings(c.chartSettings, next) };
        }
        const templates = useUiStore.getState().prefs.chartPeriodTemplates;
        const current = c.settingsByPeriod?.[profile] ?? templates[profile] ?? DEFAULT_PERIOD_CHART_SETTINGS;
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
      const currentTemplate = useUiStore.getState().prefs.chartPeriodTemplates[profile];
      const previousTemplate = currentTemplate ? structuredClone(currentTemplate) : undefined;
      const cells = new Map<WindowId, PeriodChartSettings | undefined>();
      for (const chart of charts) {
        const previous = periodProfileOf(chart.period) === profile
          ? extractPeriodSettings(chart.chartSettings)
          : chart.settingsByPeriod?.[profile];
        cells.set(chart.id, previous ? structuredClone(previous) : undefined);
      }
      const baseTemplate = currentTemplate ?? DEFAULT_PERIOD_CHART_SETTINGS;
      const nextTemplate = mergePeriodSettings(baseTemplate, applied, scope);
      useUiStore.getState().setChartPeriodTemplate(profile, nextTemplate);
      patchWindows((w) => {
        if (!isChartWindow(w)) return w;
        if (periodProfileOf(w.period) === profile) {
          const merged = mergePeriodSettings(extractPeriodSettings(w.chartSettings), applied, scope);
          const nextSettings = applyPeriodSettings(w.chartSettings, merged);
          const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod };
          delete nextMap[profile];
          return withSettingsByPeriod({ ...w, chartSettings: nextSettings }, nextMap);
        }
        const base = w.settingsByPeriod?.[profile] ?? currentTemplate ?? DEFAULT_PERIOD_CHART_SETTINGS;
        const merged = mergePeriodSettings(base, applied, scope);
        const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod, [profile]: merged };
        return withSettingsByPeriod(w, nextMap);
      });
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
      patchWindows((w) => {
        if (!isChartWindow(w) || !snapshot.cells.has(w.id)) return w;
        const previousForProfile = snapshot.cells.get(w.id);
        if (periodProfileOf(w.period) === snapshot.profile) {
          const target = previousForProfile ?? snapshot.previousTemplate ?? DEFAULT_PERIOD_CHART_SETTINGS;
          const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod };
          delete nextMap[snapshot.profile];
          return withSettingsByPeriod({ ...w, chartSettings: applyPeriodSettings(w.chartSettings, target) }, nextMap);
        }
        const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod };
        if (previousForProfile !== undefined) nextMap[snapshot.profile] = structuredClone(previousForProfile);
        else delete nextMap[snapshot.profile];
        return withSettingsByPeriod(w, nextMap);
      });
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
    mergeIndicatorIntoPanel: (cellId, indicatorId, targetPanelId) => patchSettings(cellId, (s) => edit.mergeIndicatorIntoPanel(s, indicatorId, targetPanelId)),
    splitIndicatorToNewPanel: (cellId, indicatorId, insertAt) => patchSettings(cellId, (s) => edit.splitIndicatorToNewPanel(s, indicatorId, insertAt)),
    setIndicatorAxis: (cellId, indicatorId, axis) => patchSettings(cellId, (s) => edit.setIndicatorAxis(s, indicatorId, axis)),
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

onWindowTouch((id) => {
  const state = useLayoutStore.getState();
  const link = state.layout.windows.find((w) => w.id === id)?.link ?? null;
  if (link !== null && hasChartInLink(state.layout.windows, link) && state.lastUsedLink !== link) {
    useLayoutStore.setState({ lastUsedLink: link });
  }
});
