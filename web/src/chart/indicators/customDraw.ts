import { formatDecimal, formatPrice, formatVolume, MINUS } from "../../lib/format";
import type { DayLevelDash } from "../dayLevels";
import { DEFAULT_FLOW_BAR_OPACITY, type LineWidth, type IndicatorConfig } from "../settings";
import { indicatorColorValue, mixOpaqueHex, SERIES_DIM_MIX, type ThemeTokens, withAlpha } from "../theme";
import { customLineId, customPlot, isCustom, plotStyleOf, type CustomDefinition } from "./custom";
import { lineShape } from "./customResolve";
import { type IndicatorColor, partColor, type PlotLineId } from "./kinds";
import type { ChartMaterial } from "./materials";
import type { Point } from "./protocol";

export interface CustomPaint {
  readonly tone: "candle" | "sign" | "none";
  readonly chosen: boolean;
  readonly colored: boolean;
  readonly color: IndicatorColor;
  readonly opacity: number | undefined;
  signed: boolean;
}

export const CUSTOM_PRICE_PANE_MARGINS = { top: 0.72, bottom: 0 } as const;
export const CUSTOM_AREA_ALPHA = 0.18;

export function customPaint(config: IndicatorConfig, id: PlotLineId): CustomPaint | undefined {
  if (!isCustom(config.spec)) return undefined;
  const plot = customPlot(config.spec, id);
  if (!plot) return undefined;
  return {
    tone: plot.tone,
    chosen: plotStyleOf(config.style.plots, plot.label)?.color !== undefined,
    colored: plot.colored,
    color: partColor(config.spec, config.style.colors, id),
    opacity: config.style.barOpacity,
    signed: false,
  };
}

export const samePaint = (a: CustomPaint, b: CustomPaint): boolean => a.tone === b.tone && a.chosen === b.chosen && a.colored === b.colored && a.color === b.color && a.opacity === b.opacity;

const followsSign = (paint: CustomPaint): boolean => !paint.chosen && (paint.tone === "sign" || (paint.tone === "none" && paint.signed));

export function toneColor(paint: CustomPaint, point: Point | undefined, tokens: ThemeTokens): string | undefined {
  if (!paint.colored || point?.up === undefined) return undefined;
  const base = point.up ? (paint.chosen ? indicatorColorValue(tokens, paint.color) : tokens.up) : tokens.down;
  return point.dim ? mixOpaqueHex(base, tokens.chartBg, SERIES_DIM_MIX) : base;
}

export function customBarColor(paint: CustomPaint, point: Point, tokens: ThemeTokens, opacity: number): string {
  const tone = toneColor(paint, point, tokens);
  if (tone !== undefined) return point.dim ? tone : withAlpha(tone, paint.opacity ?? Math.max(opacity, DEFAULT_FLOW_BAR_OPACITY));
  const candle = !paint.chosen && paint.tone === "candle";
  const rising = candle ? point.up !== false : point.v >= 0;
  if (point.dim) {
    const base = candle ? (rising ? tokens.candleUp : tokens.candleDown) : followsSign(paint) ? (rising ? tokens.up : tokens.down) : indicatorColorValue(tokens, paint.color);
    return mixOpaqueHex(base, tokens.chartBg, SERIES_DIM_MIX);
  }
  if (candle) return withAlpha(rising ? tokens.candleUp : tokens.candleDown, opacity);
  const solid = paint.opacity ?? Math.max(opacity, DEFAULT_FLOW_BAR_OPACITY);
  if (followsSign(paint)) return withAlpha(rising ? tokens.up : tokens.down, solid);
  return indicatorColorValue(tokens, paint.color, solid);
}

export const customLegendColor = (paint: CustomPaint, bar: boolean, tokens: ThemeTokens): string =>
  bar && !paint.chosen && (paint.tone !== "none" || paint.signed) ? tokens.text2 : indicatorColorValue(tokens, paint.color);

export function offPriceScale(config: IndicatorConfig, id: PlotLineId): boolean {
  if (config.panel !== "price" || !isCustom(config.spec)) return false;
  return customPlot(config.spec, id)?.scale !== "price" || lineShape(config, id) === "bar";
}

export const hasOwnScale = (config: IndicatorConfig, id: PlotLineId): boolean => isCustom(config.spec) && customPlot(config.spec, id)?.ownScale === true;

export const customScaleId = (config: IndicatorConfig, id: PlotLineId): string => (hasOwnScale(config, id) ? `custom:${config.id}:${id}` : `custom:${config.id}`);

export function drawsBySign(config: IndicatorConfig, id: PlotLineId): boolean {
  const paint = customPaint(config, id);
  return paint !== undefined && paint.tone === "sign" && !paint.chosen && !paint.colored && ["line", "area"].includes(lineShape(config, id));
}

export function customZeroPair(config: IndicatorConfig): { readonly bar: PlotLineId; readonly line: PlotLineId } | null {
  if (!isCustom(config.spec)) return null;
  const signed = (config.spec.definition?.plots ?? []).filter((plot) => plot.tone === "sign").map((plot) => customLineId(plot.label));
  const bar = signed.find((id) => hasOwnScale(config, id) && lineShape(config, id) === "bar");
  const line = signed.find((id) => !hasOwnScale(config, id) && ["line", "area"].includes(lineShape(config, id)));
  return bar && line ? { bar, line } : null;
}

export function isInCustomZeroPair(config: IndicatorConfig, id: PlotLineId): boolean {
  const pair = customZeroPair(config);
  return pair !== null && (id === pair.bar || id === pair.line);
}

export function customStroke(config: IndicatorConfig, id: PlotLineId): { lineWidth: LineWidth; lineStyle: DayLevelDash } {
  const label = isCustom(config.spec) ? customPlot(config.spec, id)?.label : undefined;
  const style = label === undefined ? undefined : plotStyleOf(config.style.plots, label);
  return { lineWidth: (style?.width ?? 1) as LineWidth, lineStyle: style?.dash ?? "solid" };
}

const LARGE_AMOUNTS: ReadonlySet<string> = new Set<ChartMaterial>([
  "program_net", "program_day", "program_qty", "program_qty_day", "foreign_net", "institution_net", "foreign_broker_net", "foreign_broker_day",
  "whale_day", "large_day", "mid_day", "retail_day", "revenue", "operating_income", "investing_cash_flow",
]);

export const customAxisUnit = (definition: CustomDefinition | null): "volume" | "number" =>
  definition?.plots.some((plot) => plot.scale === "volume") || definition?.series.some((name) => LARGE_AMOUNTS.has(name)) ? "volume" : "number";

const MANY = 1e4;

export function formatCustom(config: IndicatorConfig, id: PlotLineId, value: number, isIndex: boolean): string {
  const scale = isCustom(config.spec) ? customPlot(config.spec, id)?.scale : undefined;
  if (scale === "price") return formatPrice(value, isIndex);
  const size = Math.abs(value);
  if (size < MANY) return Number.isInteger(value) ? formatPrice(value, false) : formatDecimal(value);
  return `${value < 0 ? MINUS : ""}${formatVolume(size)}`;
}

export function cloudLineIds(config: IndicatorConfig): readonly [PlotLineId, PlotLineId] | null {
  if (config.panel !== "price") return null;
  if (config.spec.kind === "ichimoku") return ["spanA", "spanB"];
  if (!isCustom(config.spec)) return null;
  const { definition } = config.spec;
  const pair = definition?.cloud;
  if (!definition || !pair) return null;
  const [first, second] = pair.map((index) => definition.plots[index]?.label);
  if (first === undefined || second === undefined) return null;
  return [`plot:${first}`, `plot:${second}`];
}

export const shapeKey = (config: IndicatorConfig, ids: readonly PlotLineId[]): string =>
  [...ids.map((id) => `${id}\u0000${lineShape(config, id)}\u0000${offPriceScale(config, id)}\u0000${customScaleId(config, id)}\u0000${drawsBySign(config, id)}`), cloudLineIds(config)?.join("\u0000") ?? ""].join("\u0001");
