import type { LayoutWindow } from "../api/generated/LayoutWindow";
import type { Watchlist } from "../api/generated/Watchlist";
import { parseChartSettingsBundle, serializeChartSettingsBundle } from "../chart/settings";
import { carriesPinnedSymbol, windowId, type WindowKind } from "../layout/kinds";
import { isBrokerBoardScope, isBrokerCards, isBrokerView } from "../layout/windows/brokerPrefs";
import { isIndexIntradayView, normalizeIndexIntradayView, normalizeIndexSeries } from "../layout/windows/indexSeries";
import { isRanking } from "../layout/windows/rankingShape";
import { isProgramNetUnit, isTradesFigure } from "../layout/windows/summaryFigures";
import { isSimilarLastRef, readSimilarWindowFilters } from "../layout/windows/similarShape";
import { hasStoredTapeMatrixFields, isTapeMatrixDraftFields, readLegacyTapeMatrixConfig, restoreTapeMatrixFields } from "../layout/windows/tapeMatrixConfig";
import { isLegacyWatchView, isWatchGrid, normalizeWatchGrid, sameWatchGrid, type WatchGrid } from "../layout/windows/watchGrid";
import { isIndexCode, isStockCode } from "../lib/symbol";
import { isInvestorView, isNewsScope, normalizeInvestorView, normalizeNewsScope, type WindowState, type WindowStateOf } from "../stores/layout";
import { migrateWindowGrid } from "./watchMigration";

export type WireWindow<K extends WindowKind> = Extract<LayoutWindow, { kind: K }>;
export type DraftFields = Record<string, unknown>;

export interface RestoreContext {
  readonly lists: readonly Watchlist[];
  readonly gridOverride?: WatchGrid;
}

export interface WindowStateCodec<K extends WindowKind> {
  readonly accepts: (draft: DraftFields) => boolean;
  readonly restore: (wire: WireWindow<K>, context: RestoreContext) => WindowStateOf<K>;
  readonly toWire: (state: WindowStateOf<K>) => WireWindow<K>;
  readonly migratesLegacy?: (wire: WireWindow<K>, state: WindowStateOf<K>) => boolean;
}

export const MAX_WATCHLIST_ID_BYTES = 64;
export const MAX_SCREEN_ID_BYTES = 64;

const absent = (v: unknown): boolean => v === undefined || v === null;
const isId = (v: unknown, maxBytes: number): v is string => typeof v === "string" && v.length > 0 && new TextEncoder().encode(v).length <= maxBytes;
const isPin = (v: unknown): boolean => absent(v) || isStockCode(v);
const anyDraft = (): boolean => true;
const base = (wire: LayoutWindow) => ({ id: windowId(wire.id), link: wire.link });
const optional = <K extends string>(key: K, value: string | null | undefined): { [P in K]?: string } => (typeof value === "string" ? ({ [key]: value } as { [P in K]?: string }) : {});

const WINDOW_STATES: { readonly [K in WindowKind]: WindowStateCodec<K> } = {
  chart: {
    accepts: (w) => typeof w.symbol === "string" && typeof w.period === "string" && (w.venue === null || typeof w.venue === "string") && "chartSettings" in w,
    restore: (wire) => {
      const { venue: _venue, ...chart } = wire;
      const { chartSettings, settingsByPeriod } = parseChartSettingsBundle(wire.chartSettings, wire.period);
      return { ...chart, id: windowId(wire.id), chartSettings, ...(settingsByPeriod ? { settingsByPeriod } : {}) };
    },
    toWire: (state) => {
      const { settingsByPeriod, ...chart } = state;
      return {
        ...chart,
        chartSettings: serializeChartSettingsBundle(state.chartSettings, state.period, settingsByPeriod),
        venue: isIndexCode(state.symbol) ? null : "combined",
      };
    },
  },
  watchlist: {
    accepts: (w) => (absent(w.list) || isId(w.list, MAX_WATCHLIST_ID_BYTES))
      && (absent(w.view) || isLegacyWatchView(w.view))
      && (absent(w.grid) || isWatchGrid(w.grid)),
    restore: (wire, { lists, gridOverride }) => {
      const grid = gridOverride !== undefined ? normalizeWatchGrid(gridOverride) : migrateWindowGrid(wire, lists);
      return { ...base(wire), kind: wire.kind, ...(grid ? { grid } : {}) };
    },
    toWire: (state) => {
      const { grid, ...rest } = state;
      if (grid === undefined) return rest;
      return {
        ...rest,
        grid: grid.slots !== undefined
          ? { cols: grid.cols, rows: grid.rows, slots: [...grid.slots] }
          : { cols: grid.cols, rows: grid.rows, cells: (grid.cells ?? []).map((cell) => [...cell]), ...(grid.hidden === undefined ? {} : { hidden: [...grid.hidden] }) },
      };
    },
    migratesLegacy: (wire, state) => !sameWatchGrid(normalizeWatchGrid(wire.grid), state.grid),
  },
  screener: {
    accepts: (w) => absent(w.screen) || isId(w.screen, MAX_SCREEN_ID_BYTES),
    restore: (wire) => ({ ...base(wire), kind: wire.kind, ...optional("screen", wire.screen) }),
    toWire: (state) => state,
  },
  trades: {
    accepts: (w) => absent(w.figure) || isTradesFigure(w.figure),
    restore: (wire) => ({ ...base(wire), kind: wire.kind, ...optional("symbol", wire.symbol), ...(wire.figure === "cumulative" ? { figure: wire.figure } : {}) }),
    toWire: (state) => state,
  },
  book: { accepts: anyDraft, restore: (wire) => ({ ...base(wire), kind: wire.kind, ...optional("symbol", wire.symbol) }), toWire: (state) => state },
  program: {
    accepts: (w) => absent(w.unit) || isProgramNetUnit(w.unit),
    restore: (wire) => ({ ...base(wire), kind: wire.kind, ...optional("symbol", wire.symbol), ...(wire.unit === "amount" ? { unit: wire.unit } : {}) }),
    toWire: (state) => state,
  },
  brokers: {
    accepts: (w) => (absent(w.view) || isBrokerView(w.view))
      && (absent(w.cards) || isBrokerCards(w.cards))
      && (absent(w.boardScope) || isBrokerBoardScope(w.boardScope)),
    restore: (wire) => {
      const boardScope = "boardScope" in wire && isBrokerBoardScope(wire.boardScope) && wire.boardScope !== "top" ? wire.boardScope : undefined;
      return {
        ...base(wire),
        kind: wire.kind,
        ...optional("symbol", wire.symbol),
        ...(wire.view && wire.view !== "board" ? { view: wire.view } : {}),
        ...(wire.cards && wire.cards !== "both" ? { cards: wire.cards } : {}),
        ...(boardScope !== undefined ? { boardScope } : {}),
      };
    },
    toWire: (state) => state,
  },
  order: {
    accepts: (w) => w.venue === "combined" || w.venue === "krx" || w.venue === "nxt",
    restore: (wire) => ({ ...base(wire), kind: wire.kind, venue: wire.venue, ...optional("symbol", wire.symbol) }),
    toWire: (state) => state,
  },
  normal_order: { accepts: anyDraft, restore: (wire) => ({ ...base(wire), kind: wire.kind }), toWire: (state) => state },
  ranking: {
    accepts: (w) => isRanking(w.ranking),
    restore: (wire) => ({ ...base(wire), kind: wire.kind, ranking: wire.ranking }),
    toWire: (state) => state,
  },
  premarket: { accepts: anyDraft, restore: (wire) => ({ ...base(wire), kind: wire.kind, ...optional("symbol", wire.symbol) }), toWire: (state) => state },
  themes: { accepts: anyDraft, restore: (wire) => ({ ...base(wire), kind: wire.kind }), toWire: (state) => state },
  tape_matrix: {
    accepts: isTapeMatrixDraftFields,
    restore: (wire) => {
      const id = windowId(wire.id);
      const fields = hasStoredTapeMatrixFields(wire) ? wire : (readLegacyTapeMatrixConfig(id) ?? wire);
      return { ...base(wire), kind: wire.kind, ...restoreTapeMatrixFields(fields) };
    },
    toWire: (state) => {
      const { grid, ...rest } = state;
      return grid === undefined ? rest : { ...rest, grid: { cols: grid.cols, rows: grid.rows, cells: grid.cells.map((cell) => (cell === null ? null : { ...cell })) } };
    },
    migratesLegacy: (wire, state) => !hasStoredTapeMatrixFields(wire) && readLegacyTapeMatrixConfig(state.id) !== null,
  },
  whale: { accepts: anyDraft, restore: (wire) => ({ ...base(wire), kind: wire.kind }), toWire: (state) => state },
  similar: {
    accepts: (w) => (absent(w.lastRef) || isSimilarLastRef(w.lastRef)) && (absent(w.filters) || readSimilarWindowFilters(w.filters) !== null),
    restore: (wire) => {
      const filters = wire.filters ? readSimilarWindowFilters(wire.filters) : null;
      return {
        ...base(wire),
        kind: wire.kind,
        ...(wire.lastRef ? { lastRef: wire.lastRef } : {}),
        ...(filters ? { filters } : {}),
      };
    },
    toWire: (state) => state,
  },
  index_intraday: {
    accepts: (w) => {
      const validSeries = absent(w.series) || (Array.isArray(w.series) && w.series.every((item) => typeof item === "string"));
      return validSeries && (absent(w.view) || isIndexIntradayView(w.view));
    },
    restore: (wire) => {
      const series = normalizeIndexSeries(wire.series);
      const view = normalizeIndexIntradayView(wire.view);
      return {
        ...base(wire),
        kind: wire.kind,
        ...(series !== undefined ? { series } : {}),
        ...(view !== undefined ? { view } : {}),
      };
    },
    toWire: (state) => state,
  },
  investors: {
    accepts: (w) => absent(w.view) || isInvestorView(w.view),
    restore: (wire) => {
      const view = normalizeInvestorView(wire.view);
      return { ...base(wire), kind: wire.kind, ...(view ? { view } : {}) };
    },
    toWire: (state) => state,
  },
  news: {
    accepts: (w) => absent(w.scope) || isNewsScope(w.scope),
    restore: (wire) => {
      const scope = normalizeNewsScope(wire.scope);
      return { ...base(wire), kind: wire.kind, ...(scope !== undefined ? { scope } : {}) };
    },
    toWire: (state) => state,
  },
};

const codecOf = <K extends WindowKind>(kind: K): WindowStateCodec<K> => WINDOW_STATES[kind];

export const acceptsDraftState = (kind: WindowKind, draft: DraftFields): boolean =>
  (!carriesPinnedSymbol(kind) || isPin(draft.symbol)) && codecOf(kind).accepts(draft);

const restoreAs = <K extends WindowKind>(kind: K, wire: WireWindow<K>, context: RestoreContext): { state: WindowStateOf<K>; migratedLegacy: boolean } => {
  const codec = codecOf(kind);
  const state = codec.restore(wire, context);
  return { state, migratedLegacy: codec.migratesLegacy?.(wire, state) ?? false };
};

export const restoreWindowState = (wire: LayoutWindow, context: RestoreContext): { state: WindowState; migratedLegacy: boolean } =>
  restoreAs(wire.kind, wire, context);

const toWireAs = <K extends WindowKind>(kind: K, state: WindowStateOf<K>): WireWindow<K> => codecOf(kind).toWire(state);

export const toWireWindow = (state: WindowState): LayoutWindow => toWireAs(state.kind, state);
