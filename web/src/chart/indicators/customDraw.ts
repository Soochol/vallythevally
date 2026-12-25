import { formatDecimal, formatPrice, formatVolume, MINUS } from "../../lib/format";
import { DEFAULT_FLOW_BAR_OPACITY, type LineWidth, type IndicatorConfig } from "../settings";
import { indicatorColorValue, mixOpaqueHex, SERIES_DIM_MIX, type ThemeTokens, withAlpha } from "../theme";
import { customPlot, isCustom, plotStyleOf, type CustomDefinition, type CustomPlotStyle } from "./custom";
import { lineShape } from "./customResolve";
import { type IndicatorColor, partColor, type PlotLineId } from "./kinds";
import type { Point } from "./protocol";

export interface CustomPaint {
  readonly tone: "candle" | "sign" | "none";
  readonly chosen: boolean;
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
    color: partColor(config.spec, config.style.colors, id),
    opacity: config.style.barOpacity,
    signed: false,
  };
}

export const samePaint = (a: CustomPaint, b: CustomPaint): boolean => a.tone === b.tone && a.chosen === b.chosen && a.color === b.color && a.opacity === b.opacity;

const followsSign = (paint: CustomPaint): boolean => !paint.chosen && (paint.tone === "sign" || (paint.tone === "none" && paint.signed));

export function customBarColor(paint: CustomPaint, point: Point, tokens: ThemeTokens, opacity: number): string {
  const candle = !paint.chosen && paint.tone === "candle";
  const rising = candle ? point.up !== false : point.v >= 0;
  if (point.dim) {
    const base = candle || followsSign(paint) ? (rising ? tokens.up : tokens.down) : indicatorColorValue(tokens, paint.color);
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

export const customScaleId = (config: IndicatorConfig): string => `custom:${config.id}`;

function customLineStyleOf(config: IndicatorConfig, id: PlotLineId): CustomPlotStyle | undefined {
  const label = isCustom(config.spec) ? customPlot(config.spec, id)?.label : undefined;
  return label === undefined ? undefined : plotStyleOf(config.style.plots, label);
}

export const customLineWidth = (config: IndicatorConfig, id: PlotLineId): LineWidth => (customLineStyleOf(config, id)?.width ?? 1) as LineWidth;

export const customLineStyle = (config: IndicatorConfig, id: PlotLineId): "dashed" | "solid" => (customLineStyleOf(config, id)?.dashed ? "dashed" : "solid");

export const customAxisUnit = (definition: CustomDefinition | null): "volume" | "number" =>
  definition?.plots.some((plot) => plot.scale === "volume") || definition?.series.includes("program_net") ? "volume" : "number";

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
  [...ids.map((id) => `${id}\u0000${lineShape(config, id)}\u0000${offPriceScale(config, id)}`), cloudLineIds(config)?.join("\u0000") ?? ""].join("\u0001");
