import type { IndexArrangement } from "../../api/generated/IndexArrangement";
import type { IndexIntradayView } from "../../api/generated/IndexIntradayView";
import type { IndexRange } from "../../api/generated/IndexRange";
import type { IndexScale } from "../../api/generated/IndexScale";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { IndexSeriesStyle } from "../../api/generated/IndexSeriesStyle";
import type { IndexSpan } from "../../api/generated/IndexSpan";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isIndicatorToken, type IndicatorToken } from "../../chart/indicators/kinds";
import { isHexColor, isPaletteColorToken, type HexColor, type PaletteColorToken } from "../../lib/colors";

export type IndexLineWidth = 1 | 2 | 3 | 4;
export type IndexSeriesColor = IndicatorToken | PaletteColorToken | HexColor;

export interface IndexSeriesMeta {
  readonly id: IndexSeries;
  readonly name: string;
  readonly symbol: SymbolCode | null;
  readonly defaultColor: IndicatorToken;
  readonly defaultWidth: IndexLineWidth;
  readonly available: boolean;
}

export const INDEX_SERIES_ORDER: readonly IndexSeries[] = [
  "kospi",
  "kosdaq",
  "kospi200",
  "kospi200Futures",
];

export const DEFAULT_INDEX_SERIES: readonly IndexSeries[] = [
  "kospi",
  "kosdaq",
];

export const INDEX_LINE_WIDTHS: readonly IndexLineWidth[] = [1, 2, 3, 4];

export const INDEX_SERIES_META: Readonly<Record<IndexSeries, IndexSeriesMeta>> = Object.freeze({
  kospi: {
    id: "kospi",
    name: "코스피",
    symbol: "IDX:001",
    defaultColor: "ind-1",
    defaultWidth: 2,
    available: true,
  },
  kospi200: {
    id: "kospi200",
    name: "코스피200",
    symbol: "IDX:201",
    defaultColor: "ind-2",
    defaultWidth: 2,
    available: true,
  },
  kosdaq: {
    id: "kosdaq",
    name: "코스닥",
    symbol: "IDX:101",
    defaultColor: "ind-3",
    defaultWidth: 2,
    available: true,
  },
  kospi200Futures: {
    id: "kospi200Futures",
    name: "코스피200 선물",
    symbol: null,
    defaultColor: "ind-4",
    defaultWidth: 2,
    available: false,
  },
});

export const SHOWN_INDEX_SERIES: readonly IndexSeries[] = INDEX_SERIES_ORDER.filter((id) => INDEX_SERIES_META[id].available);

export const DEFAULT_INDEX_SPAN: IndexSpan = "regular";
export const DEFAULT_INDEX_SCALE: IndexScale = "symmetric";
export const DEFAULT_INDEX_ARRANGEMENT: IndexArrangement = "overlay";
export const DEFAULT_INDEX_RANGE: IndexRange = "today";

export function isIndexSeries(value: unknown): value is IndexSeries {
  return typeof value === "string" && Object.hasOwn(INDEX_SERIES_META, value);
}

export function isIndexSpan(value: unknown): value is IndexSpan {
  return value === "regular" || value === "extended";
}

export function isIndexScale(value: unknown): value is IndexScale {
  return value === "symmetric" || value === "tight";
}

export function isIndexArrangement(value: unknown): value is IndexArrangement {
  return value === "overlay" || value === "grid";
}

export function isIndexRange(value: unknown): value is IndexRange {
  return value === "today" || value === "fiveDays";
}

export function isIndexSeriesColor(value: unknown): value is IndexSeriesColor {
  return isIndicatorToken(value) || isPaletteColorToken(value) || isHexColor(value);
}

export function isIndexLineWidth(value: unknown): value is IndexLineWidth {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isIndexSeriesStyle(value: unknown): value is IndexSeriesStyle {
  if (!isPlainRecord(value)) return false;
  if (value.color !== undefined && value.color !== null && !isIndexSeriesColor(value.color)) return false;
  if (value.width !== undefined && value.width !== null && !isIndexLineWidth(value.width)) return false;
  return true;
}

export function isIndexIntradayView(value: unknown): value is IndexIntradayView {
  if (!isPlainRecord(value)) return false;
  if (value.span !== undefined && value.span !== null && !isIndexSpan(value.span)) return false;
  if (value.scale !== undefined && value.scale !== null && !isIndexScale(value.scale)) return false;
  if (value.arrangement !== undefined && value.arrangement !== null && !isIndexArrangement(value.arrangement)) return false;
  if (value.range !== undefined && value.range !== null && !isIndexRange(value.range)) return false;
  if (value.stock !== undefined && value.stock !== null && typeof value.stock !== "boolean") return false;
  if (value.styles !== undefined && value.styles !== null) {
    if (!isPlainRecord(value.styles)) return false;
    for (const [key, style] of Object.entries(value.styles)) {
      if (!isIndexSeries(key)) continue;
      if (style !== undefined && !isIndexSeriesStyle(style)) return false;
    }
  }
  return true;
}

export function normalizeIndexSeries(items: readonly unknown[] | null | undefined): IndexSeries[] | undefined {
  if (items === null || items === undefined) return undefined;
  const seen = new Set<IndexSeries>();
  const out: IndexSeries[] = [];
  for (const item of items) {
    if (isIndexSeries(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function normalizeIndexSeriesStyle(series: IndexSeries, style: IndexSeriesStyle | undefined): IndexSeriesStyle | undefined {
  if (!style) return undefined;
  const meta = INDEX_SERIES_META[series];
  const next: IndexSeriesStyle = {};
  if (isIndexSeriesColor(style.color) && style.color !== meta.defaultColor) {
    next.color = style.color;
  }
  if (isIndexLineWidth(style.width) && style.width !== meta.defaultWidth) {
    next.width = style.width;
  }
  return next.color !== undefined || next.width !== undefined ? next : undefined;
}

export function normalizeIndexIntradayView(view: IndexIntradayView | null | undefined): IndexIntradayView | undefined {
  if (!view) return undefined;
  const next: IndexIntradayView = {};
  if (view.span && view.span !== DEFAULT_INDEX_SPAN) next.span = view.span;
  if (view.scale && view.scale !== DEFAULT_INDEX_SCALE) next.scale = view.scale;
  if (view.arrangement && view.arrangement !== DEFAULT_INDEX_ARRANGEMENT) next.arrangement = view.arrangement;
  if (view.range && view.range !== DEFAULT_INDEX_RANGE) next.range = view.range;
  if (view.stock) next.stock = true;
  if (view.styles) {
    const cleaned: { [K in IndexSeries]?: IndexSeriesStyle } = {};
    let hasStyle = false;
    for (const series of INDEX_SERIES_ORDER) {
      const normalized = normalizeIndexSeriesStyle(series, view.styles[series]);
      if (normalized) {
        cleaned[series] = normalized;
        hasStyle = true;
      }
    }
    if (hasStyle) next.styles = cleaned;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function resolveSeriesStyle(series: IndexSeries, view?: IndexIntradayView): {
  readonly color: IndexSeriesColor;
  readonly width: IndexLineWidth;
} {
  const meta = INDEX_SERIES_META[series];
  const stored = view?.styles?.[series];
  const color = isIndexSeriesColor(stored?.color) ? stored.color : meta.defaultColor;
  const width = isIndexLineWidth(stored?.width) ? stored.width : meta.defaultWidth;
  return { color, width };
}

export function activeIndexSeries(series: readonly IndexSeries[] | undefined): readonly IndexSeries[] {
  return series === undefined ? DEFAULT_INDEX_SERIES : series;
}

export function sameIndexSeries(a: readonly IndexSeries[] | undefined, b: readonly IndexSeries[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

export function sameIndexIntradayView(a: IndexIntradayView | undefined, b: IndexIntradayView | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.span !== b.span || a.scale !== b.scale || a.arrangement !== b.arrangement || a.range !== b.range || a.stock !== b.stock) return false;
  for (const series of INDEX_SERIES_ORDER) {
    const sa = a.styles?.[series];
    const sb = b.styles?.[series];
    if (sa?.color !== sb?.color || sa?.width !== sb?.width) return false;
  }
  return true;
}
