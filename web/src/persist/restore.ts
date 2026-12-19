import type { Layout } from "../api/generated/Layout";
import type { LayoutWindow } from "../api/generated/LayoutWindow";
import { LINK_COLORS } from "../api/linkColors";
import type { LayoutSummary } from "../api/generated/LayoutSummary";
import type { Watchlist } from "../api/generated/Watchlist";
import type { Watchlists } from "../api/generated/Watchlists";
import { ApiRequestError } from "../api/http";
import { parseChartSettingsBundle } from "../chart/settings";
import { withDefaultChartSettings } from "../layout/chartDefaults";
import { MAX_WINDOWS, windowId, WINDOW_KINDS, type WindowKind } from "../layout/kinds";
import { parsePlacement } from "../layout/placement";
import { isBrokerBoardScope, isBrokerCards, isBrokerView, type BrokerBoardScope } from "../layout/windows/brokerPrefs";
import { isIndexIntradayView, normalizeIndexIntradayView, normalizeIndexSeries } from "../layout/windows/indexSeries";
import { isRanking } from "../layout/windows/rankingShape";
import { isSimilarLastRef, isSimilarWindowFilters } from "../layout/windows/similarShape";
import {
  hasStoredTapeMatrixFields,
  isTapeMatrixDraftFields,
  restoreTapeMatrixFields,
  readLegacyTapeMatrixConfig,
} from "../layout/windows/tapeMatrixConfig";
import { isLegacyWatchView, isWatchGrid, normalizeWatchGrid, sameWatchGrid, type WatchGrid } from "../layout/windows/watchGrid";
import { alignLinks, DEFAULT_LAYOUT, isInvestorView, isNewsScope, normalizeInvestorView, normalizeNewsScope, type EditableLayout, type WindowState } from "../stores/layout";
import { layoutPath, UI_STATE_PATH, WATCHLISTS_PATH } from "../api/userData";
import { isStockCode } from "../lib/symbol";
import {
  normalizeWatchlists,
  parseWatchlists,
  WATCHLISTS_VERSION,
  type WatchlistNormalizationNotice,
} from "../lib/watchlist";
import { type LegacyWatchWindow, migrateWatchlistToCellLists, migrateWindowGrid } from "./watchMigration";
import { isPublicMode } from "../api/serverMode";
import type { SaveTarget } from "../stores/persist";
import type { Unsaved } from "./saver";
import { DEFAULT_CROSSHAIR_SYNC, parseUiState, withCoachState, type UiExtra, type UiPrefs } from "./uiState";
import { unsavedValue } from "./unsaved";

export interface RestoreSources {
  uiState(): Promise<unknown>;
  layouts(): Promise<LayoutSummary[]>;
  layout(id: string): Promise<Layout>;
  watchlists(): Promise<Watchlists>;
  unsaved(target: SaveTarget): Unsaved | null;
  publicMode?: boolean;
}

export interface Restored {
  layout: EditableLayout;
  layoutDirty: boolean;
  serverCharts: readonly string[];
  ui: { prefs: UiPrefs; extra: UiExtra };
  uiDirty: boolean;
  watchlists: readonly Watchlist[];
  watchlistDirty: boolean;
  watchlistNotices: readonly WatchlistNormalizationNotice[];
  serverRevisions: Record<SaveTarget, number>;
  revisions: Record<SaveTarget, number>;
}

const revisionOf = (raw: unknown): number => {
  const r = typeof raw === "object" && raw !== null ? (raw as { revision?: unknown }).revision : undefined;
  return typeof r === "number" ? r : 0;
};

function newer(u: Unsaved | null, path: string, serverRevision: number): { value: Record<string, unknown>; revision: number } | null {
  if (u === null || u.path !== path || u.revision <= serverRevision) return null;
  const value = unsavedValue(u);
  return value && { value, revision: u.revision };
}

const isFields = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const WINDOW_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RETIRED_WINDOW_KINDS: readonly unknown[] = ["objects", "indicators", "portfolio", "scanner"];
const DRAFT_LINKS: readonly unknown[] = [null, ...LINK_COLORS];
const isWindowKind = (k: unknown): k is WindowKind => typeof k === "string" && Object.hasOwn(WINDOW_KINDS, k);

const MAX_WATCHLIST_ID_BYTES = 64;
const MAX_SCREEN_ID_BYTES = 64;
const absent = (v: unknown): boolean => v === undefined || v === null;
const isId = (v: unknown, maxBytes: number): v is string => typeof v === "string" && v.length > 0 && new TextEncoder().encode(v).length <= maxBytes;
const isPin = (v: unknown): boolean => absent(v) || isStockCode(v);
const PINNABLE_KINDS: readonly WindowKind[] = ["trades", "book", "program", "brokers", "order", "premarket"];

function isDraftWindow(w: unknown): w is LayoutWindow {
  if (!isFields(w) || typeof w.id !== "string" || !WINDOW_ID.test(w.id) || !DRAFT_LINKS.includes(w.link) || !isWindowKind(w.kind)) return false;
  if (w.kind === "watchlist") {
    return (absent(w.list) || isId(w.list, MAX_WATCHLIST_ID_BYTES))
      && (absent(w.view) || isLegacyWatchView(w.view))
      && (absent(w.grid) || isWatchGrid(w.grid));
  }
  if (w.kind === "screener") return absent(w.screen) || isId(w.screen, MAX_SCREEN_ID_BYTES);
  if (PINNABLE_KINDS.includes(w.kind) && !isPin(w.symbol)) return false;
  if (w.kind === "brokers") {
    return (
      (absent(w.view) || isBrokerView(w.view))
      && (absent(w.cards) || isBrokerCards(w.cards))
      && (absent(w.boardScope) || isBrokerBoardScope(w.boardScope))
    );
  }
  if (w.kind === "similar") {
    return (absent(w.lastRef) || isSimilarLastRef(w.lastRef)) && (absent(w.filters) || isSimilarWindowFilters(w.filters));
  }
  if (w.kind === "index_intraday") {
    const validSeries = absent(w.series) || (Array.isArray(w.series) && w.series.every((item) => typeof item === "string"));
    return validSeries && (absent(w.view) || isIndexIntradayView(w.view));
  }
  if (w.kind === "investors") return absent(w.view) || isInvestorView(w.view);
  if (w.kind === "news") return absent(w.scope) || isNewsScope(w.scope);
  if (w.kind === "tape_matrix") return isTapeMatrixDraftFields(w);
  if (w.kind === "ranking") return isRanking(w.ranking);
  if (w.kind === "order") return w.venue === "combined" || w.venue === "krx" || w.venue === "nxt";
  return w.kind !== "chart" || (typeof w.symbol === "string" && typeof w.period === "string" && (w.venue === null || typeof w.venue === "string") && "chartSettings" in w);
}

const isRetiredWindow = (w: unknown): boolean => isFields(w) && RETIRED_WINDOW_KINDS.includes(w.kind);

export function readDraftWindows(draft: unknown): LayoutWindow[] | null {
  const raw = Array.isArray(draft) ? draft.filter((w) => !isRetiredWindow(w)) : draft;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_WINDOWS || !raw.every(isDraftWindow)) return null;
  if (new Set(raw.map((w) => w.id)).size !== raw.length) return null;
  const counts = new Map<WindowKind, number>();
  for (const w of raw) counts.set(w.kind, (counts.get(w.kind) ?? 0) + 1);
  const fits = [...counts].every(([kind, n]) => n <= WINDOW_KINDS[kind].maxCount);
  return fits && counts.has("chart") ? raw : null;
}

function asLayout(v: Record<string, unknown>, stored: Layout): Layout | null {
  const windows = readDraftWindows(v.windows);
  const { sync } = v;
  const ok = v.id === stored.id && typeof v.name === "string" && windows !== null && isFields(v.placement) && isFields(sync);
  return ok ? ({ ...stored, ...v, sync: { ...stored.sync, ...sync }, windows } as Layout) : null;
}

export async function restore(src: RestoreSources): Promise<Restored> {
  const [rawUi, serverWatch] = await Promise.all([src.uiState(), src.watchlists()]);
  const serverUi = revisionOf(rawUi);
  const localUi = newer(src.unsaved("ui"), UI_STATE_PATH, serverUi);
  const rawUiSource = localUi?.value ?? rawUi;
  const ui = parseUiState(rawUiSource);
  const localWatch = newer(src.unsaved("watchlist"), WATCHLISTS_PATH, serverWatch.revision);
  const localLists = localWatch ? parseWatchlists(localWatch.value.lists) : null;
  const normalizedWatch = normalizeWatchlists(localLists ?? serverWatch.lists);
  const watchVersion = localLists !== null
    ? (typeof localWatch!.value.version === "number" ? localWatch!.value.version : undefined)
    : serverWatch.version;

  const stored = await openLayout(src, ui.prefs.lastLayoutId);
  const localLayout = stored ? newer(src.unsaved("layout"), layoutPath(stored.id), stored.revision) : null;
  const openedLayout = stored ? ((localLayout && asLayout(localLayout.value, stored)) || stored) : null;

  let watchlists = normalizedWatch.lists;
  let watchlistDirty = localLists !== null || normalizedWatch.changed;
  let migratedWindowGrids: ReadonlyMap<string, WatchGrid> | null = null;
  if (watchVersion === undefined || watchVersion < WATCHLISTS_VERSION) {
    watchlistDirty = true;
    if (watchlists.length === 1) {
      const migrated = migrateWatchlistToCellLists(watchlists[0]!, openedLayout ? watchlistWindowsOf(openedLayout) : []);
      watchlists = migrated.lists;
      migratedWindowGrids = migrated.windowGrids;
    }
  }

  const restored = stored && openedLayout
    ? restoreOpenedLayout(stored, openedLayout, localLayout?.revision ?? 0, watchlists, migratedWindowGrids)
    : {
      layout: { ...DEFAULT_LAYOUT, windows: withDefaultChartSettings(DEFAULT_LAYOUT.windows, ui.prefs.chartPeriodTemplates) }, dirty: true, serverCharts: [], revision: 0, serverRevision: 0,
    };
  const { layout } = restored;
  const uiDocumentPresent = isFields(rawUi) && (serverUi > 0 || "lastLayoutId" in rawUi || "coach" in rawUi);
  const fresh = stored === null && !uiDocumentPresent && localUi === null;
  const coachPending = fresh && (src.publicMode ?? isPublicMode());
  const nextExtra = coachPending ? withCoachState(ui.extra, "pending") : ui.extra;
  const hasStoredCrosshair = isFields(rawUiSource) && rawUiSource.crosshairSync !== undefined;
  const layoutCrosshair = {
    enabled: layout.sync.crosshair,
    scope: layout.sync.crosshairScope ?? DEFAULT_CROSSHAIR_SYNC.scope,
  };
  const migratedCrosshair = !hasStoredCrosshair;
  const lastLayoutFixed = ui.prefs.lastLayoutId !== layout.id;
  const nextPrefs: UiPrefs = {
    ...ui.prefs,
    ...(lastLayoutFixed ? { lastLayoutId: layout.id } : {}),
    ...(migratedCrosshair ? { crosshairSync: layoutCrosshair } : {}),
  };
  const serverRevisions = { layout: stored?.revision ?? 0, ui: serverUi, watchlist: serverWatch.revision };
  const uiChanged = lastLayoutFixed || migratedCrosshair || nextExtra !== ui.extra;
  return {
    layout,
    layoutDirty: restored.dirty,
    serverCharts: restored.serverCharts,
    ui: uiChanged ? { prefs: nextPrefs, extra: nextExtra } : ui,
    uiDirty: uiChanged || localUi !== null,
    watchlists,
    watchlistDirty,
    watchlistNotices: normalizedWatch.cappedMerges,
    serverRevisions,
    revisions: {
      layout: restored.revision,
      ui: Math.max(serverUi, localUi?.revision ?? 0),
      watchlist: Math.max(serverWatch.revision, localLists ? localWatch!.revision : 0),
    },
  };
}

export interface RestoredLayout {
  layout: EditableLayout;
  dirty: boolean;
  serverCharts: readonly string[];
  serverRevision: number;
  revision: number;
}

function watchlistWindowsOf(layout: Layout): LegacyWatchWindow[] {
  return layout.windows.flatMap((w) => (w.kind === "watchlist" ? [{ id: w.id, grid: w.grid, view: w.view, list: w.list }] : []));
}

function restoreOpenedLayout(
  stored: Layout,
  opened: Layout,
  localRevision: number,
  lists: readonly Watchlist[],
  gridOverrides: ReadonlyMap<string, WatchGrid> | null,
): RestoredLayout {
  let migratedLegacy = false;
  const restoredWindows = opened.windows.map((w) => {
    const override = gridOverrides?.get(w.id);
    const restoredWindow = restoreWindow(w, lists, override);
    if (w.kind === "watchlist" && restoredWindow.kind === "watchlist" && !sameWatchGrid(normalizeWatchGrid(w.grid), restoredWindow.grid)) {
      migratedLegacy = true;
    }
    if (w.kind === "tape_matrix" && !hasStoredTapeMatrixFields(w) && readLegacyTapeMatrixConfig(restoredWindow.id) !== null) migratedLegacy = true;
    return restoredWindow;
  });
  const linkedWindows = alignLinks(restoredWindows);
  return {
    layout: { id: opened.id, name: opened.name, sync: opened.sync, windows: linkedWindows, placement: parsePlacement(opened.placement) },
    dirty: opened !== stored || linkedWindows !== restoredWindows || migratedLegacy,
    serverCharts: stored.windows.filter((w) => w.kind === "chart").map((w) => w.id),
    serverRevision: stored.revision,
    revision: Math.max(stored.revision, opened !== stored ? localRevision : 0),
  };
}

export async function restoreLayout(stored: Layout, src: Pick<RestoreSources, "unsaved">, lists: readonly Watchlist[]): Promise<RestoredLayout> {
  const local = newer(src.unsaved("layout"), layoutPath(stored.id), stored.revision);
  const opened = (local && asLayout(local.value, stored)) || stored;
  return restoreOpenedLayout(stored, opened, local?.revision ?? 0, lists, null);
}

async function openLayout(src: RestoreSources, id: string | null): Promise<Layout | null> {
  if (id !== null) {
    try {
      return await src.layout(id);
    } catch (e) {
      if (!(e instanceof ApiRequestError && e.code === "not_found")) throw e;
    }
  }
  const first = (await src.layouts())[0];
  return first ? src.layout(first.id) : null;
}

const optional = <K extends string>(key: K, value: string | null | undefined): { [P in K]?: string } => (typeof value === "string" ? ({ [key]: value } as { [P in K]?: string }) : {});

function readBrokerBoardScope(raw: LayoutWindow): BrokerBoardScope | undefined {
  if (!("boardScope" in raw)) return undefined;
  return isBrokerBoardScope(raw.boardScope) && raw.boardScope !== "top" ? raw.boardScope : undefined;
}

function restoreWindow(raw: LayoutWindow, lists: readonly Watchlist[], gridOverride?: WatchGrid): WindowState {
  const base = { id: windowId(raw.id), link: raw.link };
  switch (raw.kind) {
    case "order":
      return { ...base, kind: raw.kind, venue: raw.venue, ...optional("symbol", raw.symbol) };
    case "watchlist": {
      const grid = gridOverride !== undefined ? normalizeWatchGrid(gridOverride) : migrateWindowGrid(raw, lists);
      return { ...base, kind: raw.kind, ...(grid ? { grid } : {}) };
    }
    case "screener":
      return { ...base, kind: raw.kind, ...optional("screen", raw.screen) };
    case "trades":
    case "book":
    case "program":
    case "premarket":
      return { ...base, kind: raw.kind, ...optional("symbol", raw.symbol) };
    case "brokers": {
      const boardScope = readBrokerBoardScope(raw);
      return {
        ...base,
        kind: raw.kind,
        ...optional("symbol", raw.symbol),
        ...(raw.view && raw.view !== "board" ? { view: raw.view } : {}),
        ...(raw.cards && raw.cards !== "both" ? { cards: raw.cards } : {}),
        ...(boardScope !== undefined ? { boardScope } : {}),
      };
    }
    case "ranking":
      return { ...base, kind: raw.kind, ranking: raw.ranking };
    case "similar":
      return {
        ...base,
        kind: raw.kind,
        ...(raw.lastRef ? { lastRef: raw.lastRef } : {}),
        ...(raw.filters ? { filters: raw.filters } : {}),
      };
    case "index_intraday": {
      const series = normalizeIndexSeries(raw.series);
      const view = normalizeIndexIntradayView(raw.view);
      return {
        ...base,
        kind: raw.kind,
        ...(series !== undefined ? { series } : {}),
        ...(view !== undefined ? { view } : {}),
      };
    }
    case "investors": {
      const view = normalizeInvestorView(raw.view);
      return { ...base, kind: raw.kind, ...(view ? { view } : {}) };
    }
    case "news": {
      const scope = normalizeNewsScope(raw.scope);
      return { ...base, kind: raw.kind, ...(scope !== undefined ? { scope } : {}) };
    }
    case "tape_matrix": {
      const fields = hasStoredTapeMatrixFields(raw) ? raw : (readLegacyTapeMatrixConfig(base.id) ?? raw);
      return { ...base, kind: raw.kind, ...restoreTapeMatrixFields(fields) };
    }
    case "themes":
    case "whale":
    case "normal_order":
      return { ...base, kind: raw.kind };
    case "chart":
      break;
  }
  const { venue: _venue, ...chart } = raw;
  const { chartSettings, settingsByPeriod } = parseChartSettingsBundle(raw.chartSettings, raw.period);
  return { ...chart, id: windowId(raw.id), chartSettings, ...(settingsByPeriod ? { settingsByPeriod } : {}) };
}
