import {
  type CustomData,
  type CustomSeriesOptions,
  type CustomSeriesWhitespaceData,
  customSeriesDefaultOptions,
  type IChartApi,
  type ICustomSeriesPaneRenderer,
  type ICustomSeriesPaneView,
  type ISeriesApi,
  type PaneRendererCustomData,
  type SeriesPartialOptions,
  type Time,
  type WhitespaceData,
} from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import { isLightHex } from "../../lib/colorContrast";
import type { IchimokuStyle, LineWidth } from "../settings";
import { resolvePartColor, type ThemeTokens } from "../theme";
import { toChartTime } from "../../lib/time";
import { KINDS, type IndicatorColor } from "./kinds";
import type { Point } from "./protocol";

export interface IchimokuCloudPoint extends CustomData<Time> {
  spanA?: number;
  spanB?: number;
  base: number;
}

export interface IchimokuCloudOptions extends CustomSeriesOptions {
  bullColor: string;
  bearColor: string;
  dimAfterTime?: number | null;
  dimBullColor?: string;
  dimBearColor?: string;
  opacity: number;
}

export type IchimokuCloudSeries = ISeriesApi<"Custom", Time, IchimokuCloudPoint | WhitespaceData<Time>, IchimokuCloudOptions>;

export interface IchimokuPalette {
  conversion: string;
  base: string;
  spanA: string;
  spanB: string;
  lagging: string;
}

export interface IchimokuLineOpacities {
  conversion: number;
  base: number;
  spanA: number;
  spanB: number;
  lagging: number;
}

export function ichimokuLineOpacities(chartBg: string | undefined): IchimokuLineOpacities {
  if (isLightHex(chartBg)) {
    return { conversion: 0.98, base: 1, spanA: 0.86, spanB: 0.86, lagging: 0.92 };
  }
  return { conversion: 0.96, base: 0.98, spanA: 0.72, spanB: 0.72, lagging: 0.84 };
}

export type IchimokuLineId = "conversion" | "base" | "spanA" | "spanB" | "lagging";

export function ichimokuLineWidth(baseWidth: LineWidth, id: IchimokuLineId): number {
  switch (id) {
    case "conversion":
      return baseWidth + 0.6;
    case "base":
      return baseWidth + 1;
    case "spanA":
    case "spanB":
      return baseWidth;
    case "lagging":
      return baseWidth + 0.2;
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

export function ichimokuSwatchColor(style: IchimokuStyle, palette: IchimokuPalette): string {
  if (style.showConversion) return palette.conversion;
  if (style.showBase) return palette.base;
  if (style.showSpanA || style.showCloud) return palette.spanA;
  if (style.showSpanB) return palette.spanB;
  if (style.showLagging) return palette.lagging;
  return palette.conversion;
}

export function ichimokuPalette(
  tokens: ThemeTokens,
  colors: readonly IndicatorColor[] = [],
): IchimokuPalette {
  const opacities = ichimokuLineOpacities(tokens.chartBg);
  const config = { spec: KINDS.ichimoku.defaults, style: { colors } };
  return {
    conversion: resolvePartColor(config, "conversion", tokens, opacities.conversion),
    base: resolvePartColor(config, "base", tokens, opacities.base),
    spanA: resolvePartColor(config, "spanA", tokens, opacities.spanA),
    spanB: resolvePartColor(config, "spanB", tokens, opacities.spanB),
    lagging: resolvePartColor(config, "lagging", tokens, opacities.lagging),
  };
}

export function buildIchimokuCloudPoints(
  spanA: readonly Point[],
  spanB: readonly Point[],
  display: readonly Bar[],
): IchimokuCloudPoint[] {
  const merged: IchimokuCloudPoint[] = [];
  let ia = 0;
  let ib = 0;
  let id = 0;
  while (ia < spanA.length && ib < spanB.length) {
    const a = spanA[ia]!;
    const b = spanB[ib]!;
    if (a.t < b.t) {
      ia++;
      continue;
    }
    if (b.t < a.t) {
      ib++;
      continue;
    }
    while (id < display.length && display[id]!.t < a.t) id++;
    const main = display[id];
    const base = main?.t === a.t ? main.c : (a.v + b.v) / 2;
    merged.push({ time: toChartTime(a.t), spanA: a.v, spanB: b.v, base });
    ia++;
    ib++;
  }
  const first = merged[0];
  if (!first) return [];
  const firstT = first.time as number;
  const warmup: IchimokuCloudPoint[] = [];
  for (const bar of display) {
    const t = toChartTime(bar.t) as number;
    if (t >= firstT) break;
    warmup.push({ time: toChartTime(bar.t), base: bar.c });
  }
  return warmup.length ? [...warmup, ...merged] : merged;
}

export class IchimokuCloudView implements ICustomSeriesPaneView<Time, IchimokuCloudPoint, IchimokuCloudOptions> {
  private data: PaneRendererCustomData<Time, IchimokuCloudPoint> | null = null;
  private options: IchimokuCloudOptions | null = null;

  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target, toY) =>
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          const { data, options } = this;
          if (!data?.visibleRange || !options || options.opacity <= 0) return;
          const from = Math.max(0, data.visibleRange.from - 1);
          const to = Math.min(data.bars.length - 1, data.visibleRange.to);
          ctx.save();
          ctx.globalAlpha = options.opacity;
          for (let i = from; i < to; i++) {
            const p0 = data.bars[i];
            const p1 = data.bars[i + 1];
            const a0 = p0?.originalData.spanA;
            const b0 = p0?.originalData.spanB;
            const a1 = p1?.originalData.spanA;
            const b1 = p1?.originalData.spanB;
            if (p0 === undefined || p1 === undefined || a0 === undefined || b0 === undefined || a1 === undefined || b1 === undefined) continue;
            const ya0 = toY(a0);
            const yb0 = toY(b0);
            const ya1 = toY(a1);
            const yb1 = toY(b1);
            if (ya0 === null || yb0 === null || ya1 === null || yb1 === null) continue;
            const isDim =
              options.dimAfterTime !== undefined
              && (options.dimAfterTime === null || (p1.originalData.time as number) > options.dimAfterTime);
            const bull = isDim && options.dimBullColor ? options.dimBullColor : options.bullColor;
            const bear = isDim && options.dimBearColor ? options.dimBearColor : options.bearColor;
            const d0 = a0 - b0;
            const d1 = a1 - b1;
            if ((d0 >= 0 && d1 >= 0) || (d0 <= 0 && d1 <= 0)) {
              ctx.fillStyle = d0 + d1 >= 0 ? bull : bear;
              ctx.beginPath();
              ctx.moveTo(p0.x, ya0);
              ctx.lineTo(p1.x, ya1);
              ctx.lineTo(p1.x, yb1);
              ctx.lineTo(p0.x, yb0);
              ctx.closePath();
              ctx.fill();
            } else {
              const frac = d0 / (d0 - d1);
              const xc = p0.x + (p1.x - p0.x) * frac;
              const yc = ya0 + (ya1 - ya0) * frac;
              ctx.fillStyle = d0 >= 0 ? bull : bear;
              ctx.beginPath();
              ctx.moveTo(p0.x, ya0);
              ctx.lineTo(xc, yc);
              ctx.lineTo(p0.x, yb0);
              ctx.closePath();
              ctx.fill();
              ctx.fillStyle = d1 >= 0 ? bull : bear;
              ctx.beginPath();
              ctx.moveTo(xc, yc);
              ctx.lineTo(p1.x, ya1);
              ctx.lineTo(p1.x, yb1);
              ctx.closePath();
              ctx.fill();
            }
          }
          ctx.restore();
        }),
    };
  }

  update(data: PaneRendererCustomData<Time, IchimokuCloudPoint>, options: IchimokuCloudOptions): void {
    this.data = data;
    this.options = options;
  }

  priceValueBuilder(p: IchimokuCloudPoint): number[] {
    if (p.spanA === undefined || p.spanB === undefined) return [p.base];
    return [p.spanA, p.spanB, p.base];
  }

  isWhitespace(p: IchimokuCloudPoint | CustomSeriesWhitespaceData<Time>): p is CustomSeriesWhitespaceData<Time> {
    return !("base" in p);
  }

  defaultOptions(): IchimokuCloudOptions {
    return {
      ...customSeriesDefaultOptions,
      bullColor: "#FF7272",
      bearColor: "#6FABFF",
      opacity: 0.18,
    };
  }
}

export function addIchimokuCloud(
  chart: IChartApi,
  options: SeriesPartialOptions<IchimokuCloudOptions>,
  pane: number,
): IchimokuCloudSeries {
  const series = chart.addCustomSeries(new IchimokuCloudView(), options, pane);
  series.setSeriesOrder(0);
  return series;
}
