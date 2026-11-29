import type { HeatmapThemeOrder } from "../../api/generated/HeatmapThemeOrder";
import { COLOR_RANGES, type ColorRange, DEFAULT_COLOR_RANGE } from "../../lib/heat/colors";

export const SIZE_MODES = ["traded", "equal"] as const;
export type SizeMode = (typeof SIZE_MODES)[number];

export const SORT_MODES = ["custom", "rate", "traded", "name"] as const;
export type SortMode = (typeof SORT_MODES)[number];

export const THEME_ORDERS = ["rate", "custom", "traded"] as const satisfies readonly HeatmapThemeOrder[];

export const HEATMAP_VIEWS = ["list", "board"] as const;
export type HeatmapView = (typeof HEATMAP_VIEWS)[number];

export const MAP_LAYOUTS = ["all", "themes"] as const;
export type MapLayout = (typeof MAP_LAYOUTS)[number];

export interface HeatmapSettings {
  range: ColorRange;
  size: SizeMode;
  sort: SortMode;
  view: HeatmapView;
  order: HeatmapThemeOrder;
  map: MapLayout;
  zoom: string | null;
}

export const DEFAULT_SETTINGS: HeatmapSettings = { range: DEFAULT_COLOR_RANGE, size: "traded", sort: "rate", view: "list", order: "rate", map: "all", zoom: null };

export const SIZE_LABEL: Record<SizeMode, string> = { traded: "거래대금", equal: "같게" };
export const SORT_LABEL: Record<SortMode, string> = { custom: "내 순서", rate: "등락률", traded: "거래대금", name: "이름" };
export const ORDER_LABEL: Record<HeatmapThemeOrder, string> = { rate: "가중 평균 등락률", custom: "내 순서", traded: "거래대금" };
export const VIEW_LABEL: Record<HeatmapView, string> = { list: "리스트", board: "히트맵" };
export const MAP_LABEL: Record<MapLayout, string> = { all: "통합", themes: "테마별" };

function oneOf<T extends string>(values: readonly T[], raw: string | null, fallback: T): T {
  return values.find((value) => value === raw) ?? fallback;
}

export function parseSettings(params: URLSearchParams): HeatmapSettings {
  const range = COLOR_RANGES.find((value) => String(value) === params.get("range")) ?? DEFAULT_SETTINGS.range;
  const rawZoom = params.get("zoom")?.trim() ?? "";
  return {
    range,
    size: oneOf(SIZE_MODES, params.get("size"), DEFAULT_SETTINGS.size),
    sort: oneOf(SORT_MODES, params.get("sort"), DEFAULT_SETTINGS.sort),
    view: oneOf(HEATMAP_VIEWS, params.get("view"), DEFAULT_SETTINGS.view),
    order: oneOf(THEME_ORDERS, params.get("order"), DEFAULT_SETTINGS.order),
    map: oneOf(MAP_LAYOUTS, params.get("map"), DEFAULT_SETTINGS.map),
    zoom: rawZoom.length > 0 ? rawZoom : null,
  };
}

export function withSettings(params: URLSearchParams, next: HeatmapSettings): URLSearchParams {
  const out = new URLSearchParams(params);
  out.delete("source");
  out.delete("theme");
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof HeatmapSettings)[]) {
    if (key === "zoom") {
      if (next.zoom === null || next.zoom.trim() === "") out.delete("zoom");
      else out.set("zoom", next.zoom);
      continue;
    }
    if (next[key] === DEFAULT_SETTINGS[key]) out.delete(key);
    else out.set(key, String(next[key]));
  }
  return out;
}
