import type { HeatmapThemeOrder } from "../../api/generated/HeatmapThemeOrder";
import { deviceStorage } from "../../lib/deviceStorage";
import { COLOR_RANGES, type ColorRange } from "../../lib/heat/colors";

export const SIZE_MODES = ["even", "traded", "equal"] as const;
export type SizeMode = (typeof SIZE_MODES)[number];

export const SORT_MODES = ["custom", "rate", "traded", "name"] as const;
export type SortMode = (typeof SORT_MODES)[number];

export const THEME_ORDERS = ["rate", "custom", "traded"] as const satisfies readonly HeatmapThemeOrder[];

export const HEATMAP_VIEWS = ["leading", "board", "list"] as const;
export type HeatmapView = (typeof HEATMAP_VIEWS)[number];

export const DESKTOP_VIEWS = ["leading", "board"] as const satisfies readonly HeatmapView[];

export const MAP_LAYOUTS = ["all", "themes"] as const;
export type MapLayout = (typeof MAP_LAYOUTS)[number];

export const HEATMAP_LOOKS = ["calm", "led"] as const;
export type HeatmapLook = (typeof HEATMAP_LOOKS)[number];

export const HEATMAP_PREFS_STORAGE_KEY = "vally.heatmap.prefs.v1";

export const DEFAULT_RANGE: ColorRange = 20;
const FIRST_DEFAULT_RANGE: ColorRange = 8;

export interface ViewSortPrefs {
  readonly sort: SortMode;
  readonly order: HeatmapThemeOrder;
}

export interface StoredHeatmapPrefs {
  readonly view: HeatmapView;
  readonly byView: Readonly<Record<HeatmapView, ViewSortPrefs>>;
  readonly map: MapLayout;
  readonly size: SizeMode;
  readonly range: ColorRange;
  readonly look: HeatmapLook;
}

export interface HeatmapSettings {
  range: ColorRange;
  size: SizeMode;
  sort: SortMode;
  view: HeatmapView;
  order: HeatmapThemeOrder;
  map: MapLayout;
  look: HeatmapLook;
  zoom: string | null;
}

export type HeatmapSettingsPatch = Partial<Omit<HeatmapSettings, "zoom">>;

export const VIEW_DEFAULTS: Readonly<Record<HeatmapView, ViewSortPrefs>> = {
  list: { sort: "rate", order: "rate" },
  board: { sort: "rate", order: "rate" },
  leading: { sort: "rate", order: "rate" },
};

export const DEFAULT_PREFS: StoredHeatmapPrefs = {
  view: "board",
  byView: {
    list: VIEW_DEFAULTS.list,
    board: VIEW_DEFAULTS.board,
    leading: VIEW_DEFAULTS.leading,
  },
  map: "all",
  size: "even",
  range: DEFAULT_RANGE,
  look: "calm",
};

export function defaultSettingsFor(view: HeatmapView): HeatmapSettings {
  const { sort, order } = VIEW_DEFAULTS[view];
  return {
    range: DEFAULT_PREFS.range,
    size: DEFAULT_PREFS.size,
    sort,
    view,
    order,
    map: DEFAULT_PREFS.map,
    look: DEFAULT_PREFS.look,
    zoom: null,
  };
}

export const DEFAULT_SETTINGS: HeatmapSettings = defaultSettingsFor(DEFAULT_PREFS.view);

export const SIZE_LABEL: Record<SizeMode, string> = { even: "고르게", traded: "거래대금", equal: "같게" };
export function sizeOptionTitle(size: SizeMode, noTradedNote: string | undefined): string | undefined {
  if (size === "equal") return undefined;
  return noTradedNote ?? (size === "even" ? "거래대금 차이를 줄여 작은 종목도 보이게 합니다" : undefined);
}
export const SORT_LABEL: Record<SortMode, string> = { custom: "내 순서", rate: "등락률", traded: "거래대금", name: "이름" };
export const ORDER_LABEL: Record<HeatmapThemeOrder, string> = { rate: "가중 평균 등락률", custom: "내 순서", traded: "거래대금" };
export const VIEW_LABEL: Record<HeatmapView, string> = { list: "리스트", board: "히트맵", leading: "주도섹터" };
export const MAP_LABEL: Record<MapLayout, string> = { all: "통합", themes: "테마별" };
export const LOOK_LABEL: Record<HeatmapLook, string> = { calm: "고요", led: "전광판" };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(values: readonly T[], raw: unknown, fallback: T): T {
  return typeof raw === "string" ? (values.find((value) => value === raw) ?? fallback) : fallback;
}

function parseColorRangeNumber(raw: unknown, fallback: ColorRange): ColorRange {
  return typeof raw === "number" ? (COLOR_RANGES.find((value) => value === raw) ?? fallback) : fallback;
}

function parseStoredRange(parsed: Record<string, unknown>): ColorRange {
  const defaultWhenSaved = parseColorRangeNumber(parsed.defaultRange, FIRST_DEFAULT_RANGE);
  return parsed.range === defaultWhenSaved ? DEFAULT_RANGE : parseColorRangeNumber(parsed.range, DEFAULT_RANGE);
}

function parseViewSortPrefs(raw: unknown, fallback: ViewSortPrefs): ViewSortPrefs {
  if (!isPlainRecord(raw)) return fallback;
  return {
    sort: oneOf(SORT_MODES, raw.sort, fallback.sort),
    order: oneOf(THEME_ORDERS, raw.order, fallback.order),
  };
}

export function parseStoredPrefs(raw: string | null): StoredHeatmapPrefs {
  if (raw === null) return DEFAULT_PREFS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_PREFS;
  }
  if (!isPlainRecord(parsed)) return DEFAULT_PREFS;
  const byView = isPlainRecord(parsed.byView) ? parsed.byView : null;
  return {
    view: oneOf(HEATMAP_VIEWS, parsed.view, DEFAULT_PREFS.view),
    byView: {
      list: parseViewSortPrefs(byView?.list, VIEW_DEFAULTS.list),
      board: parseViewSortPrefs(byView?.board, VIEW_DEFAULTS.board),
      leading: parseViewSortPrefs(byView?.leading, VIEW_DEFAULTS.leading),
    },
    map: oneOf(MAP_LAYOUTS, parsed.map, DEFAULT_PREFS.map),
    size: oneOf(SIZE_MODES, parsed.size, DEFAULT_PREFS.size),
    range: parseStoredRange(parsed),
    look: oneOf(HEATMAP_LOOKS, parsed.look, DEFAULT_PREFS.look),
  };
}

export function loadHeatmapPrefs(storage: Storage | null = deviceStorage()): StoredHeatmapPrefs {
  if (storage === null) return DEFAULT_PREFS;
  try {
    return parseStoredPrefs(storage.getItem(HEATMAP_PREFS_STORAGE_KEY));
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveHeatmapPrefs(prefs: StoredHeatmapPrefs, storage: Storage | null = deviceStorage()): void {
  if (storage === null) return;
  try {
    storage.setItem(HEATMAP_PREFS_STORAGE_KEY, JSON.stringify({ ...prefs, defaultRange: DEFAULT_RANGE }));
  } catch {
    return;
  }
}

export function parseSettings(params: URLSearchParams, stored: StoredHeatmapPrefs = DEFAULT_PREFS): HeatmapSettings {
  const view = oneOf(HEATMAP_VIEWS, params.get("view"), stored.view);
  const viewPrefs = stored.byView[view];
  const range = COLOR_RANGES.find((value) => String(value) === params.get("range")) ?? stored.range;
  const rawZoom = params.get("zoom")?.trim() ?? "";
  return {
    range,
    size: oneOf(SIZE_MODES, params.get("size"), stored.size),
    sort: oneOf(SORT_MODES, params.get("sort"), viewPrefs.sort),
    view,
    order: oneOf(THEME_ORDERS, params.get("order"), viewPrefs.order),
    map: oneOf(MAP_LAYOUTS, params.get("map"), stored.map),
    look: oneOf(HEATMAP_LOOKS, params.get("look"), stored.look),
    zoom: rawZoom.length > 0 ? rawZoom : null,
  };
}

export function parseDesktopSettings(params: URLSearchParams, stored: StoredHeatmapPrefs = DEFAULT_PREFS): HeatmapSettings {
  const settings = parseSettings(params, stored);
  if (settings.view !== "list") return settings;
  const asBoard = new URLSearchParams(params);
  for (const key of ["sort", "order"]) asBoard.delete(key);
  asBoard.set("view", "board");
  return parseSettings(asBoard, stored);
}

function setOrDelete(out: URLSearchParams, key: string, value: string, defaultValue: string): void {
  if (value === defaultValue) out.delete(key);
  else out.set(key, value);
}

export function withSettings(params: URLSearchParams, next: HeatmapSettings): URLSearchParams {
  const out = new URLSearchParams(params);
  out.delete("source");
  out.delete("theme");
  out.delete("sector");
  const defaults = defaultSettingsFor(next.view);
  setOrDelete(out, "view", next.view, DEFAULT_PREFS.view);
  setOrDelete(out, "sort", next.sort, defaults.sort);
  setOrDelete(out, "order", next.order, defaults.order);
  setOrDelete(out, "map", next.map, defaults.map);
  setOrDelete(out, "size", next.size, defaults.size);
  setOrDelete(out, "range", String(next.range), String(defaults.range));
  setOrDelete(out, "look", next.look, defaults.look);
  if (next.zoom === null || next.zoom.trim() === "") out.delete("zoom");
  else out.set("zoom", next.zoom);
  return out;
}

export function withViewSort(
  params: URLSearchParams,
  view: HeatmapView,
  patch: Partial<ViewSortPrefs>,
): URLSearchParams {
  const out = new URLSearchParams(params);
  const defaults = VIEW_DEFAULTS[view];
  if (patch.sort !== undefined) setOrDelete(out, "sort", patch.sort, defaults.sort);
  if (patch.order !== undefined) setOrDelete(out, "order", patch.order, defaults.order);
  return out;
}

export function applyViewSortPatch(
  prefs: StoredHeatmapPrefs,
  view: HeatmapView,
  patch: Partial<ViewSortPrefs>,
): StoredHeatmapPrefs {
  return {
    ...prefs,
    byView: {
      ...prefs.byView,
      [view]: { ...prefs.byView[view], ...patch },
    },
  };
}

export function applySettingsToPrefs(prefs: StoredHeatmapPrefs, next: HeatmapSettings): StoredHeatmapPrefs {
  return {
    view: next.view,
    byView: {
      ...prefs.byView,
      [next.view]: { sort: next.sort, order: next.order },
    },
    map: next.map,
    size: next.size,
    range: next.range,
    look: next.look,
  };
}

export function switchViewPrefs(
  prefs: StoredHeatmapPrefs,
  current: HeatmapSettings,
  nextView: HeatmapView,
): { prefs: StoredHeatmapPrefs; settings: HeatmapSettings } {
  const target = prefs.byView[nextView];
  const nextPrefs: StoredHeatmapPrefs = {
    ...prefs,
    view: nextView,
    map: current.map,
    size: current.size,
    range: current.range,
    look: current.look,
  };
  const settings: HeatmapSettings = {
    view: nextView,
    sort: target.sort,
    order: target.order,
    map: current.map,
    size: current.size,
    range: current.range,
    look: current.look,
    zoom: null,
  };
  return { prefs: nextPrefs, settings };
}
