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
import type { ProgramFlow } from "../api/generated/ProgramFlow";
import type { Ranking } from "../api/generated/Ranking";
import type { SimilarLastRef } from "../api/generated/SimilarLastRef";
import type { SimilarWindowFilters } from "../api/generated/SimilarWindowFilters";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { TapeMatrixCols } from "../api/generated/TapeMatrixCols";
import type { TapeMatrixDepth } from "../api/generated/TapeMatrixDepth";
import type { TapeMatrixShow } from "../api/generated/TapeMatrixShow";
import type { TradesFlow } from "../api/generated/TradesFlow";
import type { Venue } from "../api/generated/Venue";
import type { WatchArrange } from "../api/generated/WatchArrange";
import type { WatchColumnCount } from "../api/generated/WatchColumnCount";
import type { WatchView } from "../api/generated/WatchView";
import {
  applyPeriodSettings,
  type ChartSettings,
  CODE_DEFAULT_PERIOD_SETTINGS,
  defaultPeriodSettings,
  extractPeriodSettings,
  type PeriodApplyScope,
  type PeriodChartSettings,
  type PeriodProfile,
  periodProfileOf,
  type PeriodSettingsMap,
  samePeriodSettings,
} from "../chart/settings";
import type { BrokerBoardScope, BrokerCards, BrokerView } from "../features/brokers/prefs";
import { withDefaultChartSettings } from "../layout/chartDefaults";
import type { DockOrigins } from "../layout/dock/floats";
import type { Size } from "../layout/dock/geometry";
import { windowId, WINDOW_KINDS, type WindowId, type WindowIdentity } from "../layout/kinds";
import type { Placement } from "../layout/placement";
import { defaultRanking } from "../layout/ranking";
import type { GroupSymbols } from "../persist/groupSymbols";
import type { ReclaimedWindow } from "./windowReclaim";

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
export type TradesWindowState = { id: WindowId; link: LinkColor | null; kind: "trades"; symbol?: SymbolCode; flow?: TradesFlow };
export type ProgramWindowState = { id: WindowId; link: LinkColor | null; kind: "program"; symbol?: SymbolCode; flow?: ProgramFlow };
export type PinnableWindowState =
  | { id: WindowId; link: LinkColor | null; kind: Exclude<PinnableKind, "trades" | "program">; symbol?: SymbolCode }
  | TradesWindowState
  | ProgramWindowState;
export type { ProgramFlow, TradesFlow };

export const DEFAULT_TRADES_FLOW: TradesFlow = { open: false, span: "m5" };
export const DEFAULT_PROGRAM_FLOW: ProgramFlow = { open: false, unit: "quantity" };

export function isTradesFlow(value: unknown): value is TradesFlow {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!("open" in value) || !("span" in value)) return false;
  return typeof value.open === "boolean" && (value.span === "m1" || value.span === "m5" || value.span === "m20");
}

export function isProgramFlow(value: unknown): value is ProgramFlow {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!("open" in value) || !("unit" in value)) return false;
  return typeof value.open === "boolean" && (value.unit === "quantity" || value.unit === "amount");
}

export function normalizeTradesFlow(flow: TradesFlow | null | undefined): TradesFlow | undefined {
  if (flow === null || flow === undefined || (flow.open === DEFAULT_TRADES_FLOW.open && flow.span === DEFAULT_TRADES_FLOW.span)) return undefined;
  return { open: flow.open, span: flow.span };
}

export function normalizeProgramFlow(flow: ProgramFlow | null | undefined): ProgramFlow | undefined {
  if (flow === null || flow === undefined || (flow.open === DEFAULT_PROGRAM_FLOW.open && flow.unit === DEFAULT_PROGRAM_FLOW.unit)) return undefined;
  return { open: flow.open, unit: flow.unit };
}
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
export type OtherWindowState =
  | { id: WindowId; link: LinkColor | null; kind: "indicators" | "scanner" | "themes" | "whale" | "portfolio" }
  | WatchlistWindowState
  | ScreenerWindowState
  | PinnableWindowState
  | BrokersWindowState
  | OrderWindowState
  | RankingWindowState
  | SimilarWindowState
  | IndexIntradayWindowState
  | InvestorsWindowState
  | TapeMatrixWindowState;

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

export type SymbolTarget = Pick<SymbolInfo, "code"> & { name?: string };
export type SymbolChange = { changed: WindowId[]; notice: string | null };

export const ARRANGEMENT_STEPS = 20;
export type Arrangement = Pick<EditableLayout, "windows" | "placement">;
export type ArrangementStep = { id: number; before: Arrangement; dockOrigins: DockOrigins; groupSymbols: GroupSymbols; reclaimed?: ReclaimedWindow };
export type DockRoom = { area: Size; gap: number };

export const DEFAULT_LAYOUT_ID = "01900000-0000-7000-8000-000000000001";
export const DEFAULT_LAYOUT: EditableLayout = {
  id: DEFAULT_LAYOUT_ID,
  name: "기본",
  sync: { crosshair: true, scroll: true, crosshairScope: "all" },
  windows: withDefaultChartSettings([
    { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", period: "D" },
    { id: windowId("watchlist"), link: "a", kind: "watchlist" },
    { id: windowId("screener"), link: "a", kind: "screener" },
  ], {}),
  placement: { v: 1, dock: null, canvas: null },
};

export function withSettingsByPeriod(cell: ChartWindowState, nextMap: PeriodSettingsMap): ChartWindowState {
  const { settingsByPeriod: _old, ...rest } = cell;
  return Object.keys(nextMap).length > 0 ? { ...rest, settingsByPeriod: nextMap } : rest;
}

export function switchCellPeriod(cell: ChartWindowState, period: Period, templates: PeriodSettingsMap): ChartWindowState {
  if (cell.period === period) return cell;
  const prevProfile = periodProfileOf(cell.period);
  const nextProfile = periodProfileOf(period);
  if (prevProfile === nextProfile) return { ...cell, period };
  const prevCurrent = extractPeriodSettings(cell.chartSettings);
  const nextMap: PeriodSettingsMap = { ...cell.settingsByPeriod };
  const nextTarget = nextMap[nextProfile] ?? defaultPeriodSettings(nextProfile, templates);
  delete nextMap[nextProfile];
  const keepPrev = !samePeriodSettings(prevCurrent, CODE_DEFAULT_PERIOD_SETTINGS[prevProfile])
    || !samePeriodSettings(prevCurrent, defaultPeriodSettings(prevProfile, templates));
  if (keepPrev) {
    nextMap[prevProfile] = prevCurrent;
  }
  const nextChartSettings = applyPeriodSettings(cell.chartSettings, nextTarget);
  return withSettingsByPeriod({ ...cell, period, chartSettings: nextChartSettings }, nextMap);
}

export function freeWindowId(windows: readonly WindowState[], kind: OtherWindowKind): WindowId {
  const used = new Set<string>(windows.map((w) => w.id));
  let n = 1;
  while (used.has(n === 1 ? kind : `${kind}-${n}`)) n += 1;
  return windowId(n === 1 ? kind : `${kind}-${n}`);
}

export function freeChartId(windows: readonly WindowState[]): WindowId {
  const used = new Set<string>(windows.map((w) => w.id));
  for (;;) {
    const id = `chart-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    if (!used.has(id)) return windowId(id);
  }
}

export function withOptional<W, K extends string>(w: W, key: K, value: string | null): W {
  if ((w as Record<string, unknown>)[key] === (value ?? undefined)) return w;
  const { [key]: _old, ...rest } = w as Record<string, unknown>;
  return (value === null ? rest : { ...rest, [key]: value }) as W;
}
