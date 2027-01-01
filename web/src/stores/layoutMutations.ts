import type { IndexIntradayView } from "../api/generated/IndexIntradayView";
import type { IndexSeries } from "../api/generated/IndexSeries";
import type { InvestorView } from "../api/generated/InvestorView";
import type { LinkColor } from "../api/generated/LinkColor";
import type { NewsScope } from "../api/generated/NewsScope";
import type { SimilarLastRef } from "../api/generated/SimilarLastRef";
import type { SimilarWindowFilters } from "../api/generated/SimilarWindowFilters";
import {
  applyPeriodSettings,
  defaultPeriodSettings,
  extractPeriodSettings,
  mergePeriodSettings,
  type PeriodApplyScope,
  type PeriodChartSettings,
  type PeriodProfile,
  periodProfileOf,
  type PeriodSettingsMap,
} from "../chart/settings";
import {
  normalizeIndexIntradayView,
  normalizeIndexSeries,
  sameIndexIntradayView,
  sameIndexSeries,
} from "../layout/windows/indexSeries";
import { normalizeWatchGrid, sameWatchGrid, type WatchGrid } from "../layout/windows/watchGrid";
import type { DockOrigins } from "../layout/dock/floats";
import type { WindowId } from "../layout/kinds";
import type { GroupSymbols } from "../persist/groupSymbols";
import {
  chartWindows,
  chartWithSymbol,
  isChartWindow,
  isFollowsWindow,
  isWindowLocked,
  pruneGroupSymbols,
  resolveLastUsedLink,
} from "./layoutLinks";
import {
  type ArrangementStep,
  type ChartWindowState,
  type EditableLayout,
  type IndexIntradayWindowState,
  type PeriodApplyAllSnapshot,
  type SimilarWindowState,
  type WindowState,
  normalizeInvestorView,
  normalizeNewsScope,
  withSettingsByPeriod,
} from "./layoutModel";

export function returnToArrangementStep(
  state: {
    readonly layout: EditableLayout;
    readonly revision: number;
    readonly groupSymbols: GroupSymbols;
    readonly lastUsedLink: LinkColor | null;
    readonly lockedWindows: readonly WindowId[];
  },
  step: ArrangementStep,
): {
  readonly dockOrigins: DockOrigins;
  readonly groupSymbols: GroupSymbols;
  readonly lastUsedLink: LinkColor | null;
  readonly layout: EditableLayout;
  readonly lockedWindows: readonly WindowId[];
  readonly revision: number;
} {
  const current = new Map(state.layout.windows.map((w) => [w.id, w]));
  const leaders = new Map<LinkColor, ChartWindowState>();
  for (const chart of chartWindows(state.layout)) {
    if (chart.link !== null && !leaders.has(chart.link) && !isWindowLocked(chart, state.lockedWindows)) leaders.set(chart.link, chart);
  }
  const returnedLeaders = new Map<LinkColor, ChartWindowState>();
  const restore = (w: WindowState): WindowState => {
    if (!isChartWindow(w) || w.link === null || isWindowLocked(w, step.lockedWindows)) return w;
    const leader = leaders.get(w.link) ?? returnedLeaders.get(w.link);
    if (leader) return chartWithSymbol(w, leader.symbol);
    returnedLeaders.set(w.link, w);
    return w;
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
  const groupSymbols: GroupSymbols = { ...state.groupSymbols };
  for (const link of restoredLinks) {
    if (groupSymbols[link] === undefined && !survivingChartLinks.has(link) && step.groupSymbols[link] !== undefined) {
      groupSymbols[link] = step.groupSymbols[link];
    }
  }
  for (const [link, chart] of returnedLeaders) groupSymbols[link] = chart.symbol;
  const lockedWindows = windows
    .filter(({ id }) => (current.has(id) ? state : step).lockedWindows.includes(id))
    .map(({ id }) => id);
  return {
    dockOrigins: step.dockOrigins,
    groupSymbols: pruneGroupSymbols(windows, groupSymbols),
    lastUsedLink: resolveLastUsedLink(windows, state.lastUsedLink),
    layout: { ...state.layout, windows, placement: step.before.placement },
    lockedWindows,
    revision: state.revision + 1,
  };
}

export function patchWatchGridWindow(w: WindowState, grid: WatchGrid | null): WindowState {
  if (w.kind !== "watchlist") return w;
  const nextGrid = normalizeWatchGrid(grid);
  if (sameWatchGrid(w.grid, nextGrid)) return w;
  const { grid: _old, ...rest } = w;
  return nextGrid === undefined ? rest : { ...rest, grid: nextGrid };
}

export function patchSimilarWindow(
  w: WindowState,
  patch: { readonly lastRef?: SimilarLastRef | null; readonly filters?: SimilarWindowFilters | null },
): WindowState {
  if (w.kind !== "similar") return w;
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
      w.filters.scope === nextFilters.scope &&
      String(w.filters.exclude ?? []) === String(nextFilters.exclude ?? []));
  if (sameRef && sameFilters) return w;
  const next: SimilarWindowState = { id: w.id, link: w.link, kind: "similar" };
  if (nextLastRef !== undefined) next.lastRef = nextLastRef;
  if (nextFilters !== undefined) next.filters = nextFilters;
  return next;
}

export function patchIndexIntradayWindow(
  w: WindowState,
  patch: { readonly series?: readonly IndexSeries[] | null; readonly view?: IndexIntradayView | null },
): WindowState {
  if (w.kind !== "index_intraday") return w;
  const nextSeries = patch.series === null ? undefined : patch.series !== undefined ? normalizeIndexSeries(patch.series) : w.series;
  const nextView = patch.view === null ? undefined : patch.view !== undefined ? normalizeIndexIntradayView(patch.view) : w.view;
  if (sameIndexSeries(w.series, nextSeries) && sameIndexIntradayView(w.view, nextView)) return w;
  const next: IndexIntradayWindowState = { id: w.id, link: w.link, kind: "index_intraday" };
  if (nextSeries !== undefined) next.series = nextSeries;
  if (nextView !== undefined) next.view = nextView;
  return next;
}

export function patchInvestorsWindow(w: WindowState, view: InvestorView | null): WindowState {
  if (w.kind !== "investors") return w;
  const nextView = normalizeInvestorView(view);
  const same =
    w.view === nextView ||
    (w.view !== undefined &&
      nextView !== undefined &&
      w.view.unit === nextView.unit &&
      w.view.period === nextView.period &&
      w.view.party === nextView.party &&
      w.view.graph === nextView.graph);
  if (same) return w;
  const { view: _old, ...rest } = w;
  return nextView === undefined ? rest : { ...rest, view: nextView };
}

export function patchNewsWindow(w: WindowState, scope: NewsScope): WindowState {
  if (w.kind !== "news") return w;
  const nextScope = normalizeNewsScope(scope);
  if (w.scope === nextScope) return w;
  const { scope: _old, ...rest } = w;
  return nextScope === undefined ? rest : { ...rest, scope: nextScope };
}

export function patchNewsGraph(w: WindowState, graph: boolean): WindowState {
  if (w.kind !== "news" || (w.graph ?? false) === graph) return w;
  const { graph: _old, ...rest } = w;
  return graph ? { ...rest, graph } : rest;
}

export function applyPeriodSettingsToWindow(
  w: WindowState,
  profile: PeriodProfile,
  applied: PeriodChartSettings,
  templates: PeriodSettingsMap,
  scope: PeriodApplyScope,
): WindowState {
  if (!isChartWindow(w)) return w;
  if (periodProfileOf(w.period) === profile) {
    const merged = mergePeriodSettings(extractPeriodSettings(w.chartSettings), applied, scope);
    const nextSettings = applyPeriodSettings(w.chartSettings, merged);
    const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod };
    delete nextMap[profile];
    return withSettingsByPeriod({ ...w, chartSettings: nextSettings }, nextMap);
  }
  const base = w.settingsByPeriod?.[profile] ?? defaultPeriodSettings(profile, templates);
  const merged = mergePeriodSettings(base, applied, scope);
  const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod, [profile]: merged };
  return withSettingsByPeriod(w, nextMap);
}

export function restorePeriodSettingsOnWindow(
  w: WindowState,
  snapshot: PeriodApplyAllSnapshot,
): WindowState {
  if (!isChartWindow(w) || !snapshot.cells.has(w.id)) return w;
  const previousForProfile = snapshot.cells.get(w.id);
  if (periodProfileOf(w.period) === snapshot.profile) {
    const target = previousForProfile ?? defaultPeriodSettings(snapshot.profile, { [snapshot.profile]: snapshot.previousTemplate });
    const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod };
    delete nextMap[snapshot.profile];
    return withSettingsByPeriod({ ...w, chartSettings: applyPeriodSettings(w.chartSettings, target) }, nextMap);
  }
  const nextMap: PeriodSettingsMap = { ...w.settingsByPeriod };
  if (previousForProfile !== undefined) nextMap[snapshot.profile] = structuredClone(previousForProfile);
  else delete nextMap[snapshot.profile];
  return withSettingsByPeriod(w, nextMap);
}