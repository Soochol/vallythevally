import {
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
import { withAlpha } from "../theme";
import { dashPattern, type OverlayLineStyle, type OverlayPoint } from "./overlayLine";

export interface BaselineOverlayOptions extends CustomSeriesOptions {
  baseValue: number;
  topColor: string;
  bottomColor: string;
  filled: boolean;
  dimTopColor?: string;
  dimBottomColor?: string;
  lineWidth: number;
  lineStyle: OverlayLineStyle;
  opacity: number;
}

export type BaselineOverlaySeries = ISeriesApi<"Custom", Time, OverlayPoint | WhitespaceData<Time>, BaselineOverlayOptions>;

export interface BaselineSegment {
  readonly side: "top" | "bottom";
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export function splitBaselineSegment(
  x0: number,
  y0: number,
  v0: number,
  x1: number,
  y1: number,
  v1: number,
  baseValue: number,
  yBase: number,
): BaselineSegment[] {
  if (v0 >= baseValue && v1 >= baseValue) {
    return [{ side: "top", x0, y0, x1, y1 }];
  }
  if (v0 <= baseValue && v1 <= baseValue) {
    return [{ side: "bottom", x0, y0, x1, y1 }];
  }
  const dy = y1 - y0;
  const frac = dy === 0 ? 0.5 : (yBase - y0) / dy;
  const xc = x0 + (x1 - x0) * frac;
  const firstSide: "top" | "bottom" = v0 > baseValue ? "top" : "bottom";
  const secondSide: "top" | "bottom" = firstSide === "top" ? "bottom" : "top";
  return [
    { side: firstSide, x0, y0, x1: xc, y1: yBase },
    { side: secondSide, x0: xc, y0: yBase, x1, y1 },
  ];
}

const PEAK_FILL_ALPHA = 0.44;

interface FillRun {
  readonly side: BaselineSegment["side"];
  readonly color: string;
  readonly points: { readonly x: number; readonly y: number }[];
}

function extendFillRuns(runs: FillRun[], segment: BaselineSegment, color: string, joined: boolean): void {
  const last = runs.at(-1);
  const end = { x: segment.x1, y: segment.y1 };
  if (joined && last?.side === segment.side && last.color === color) last.points.push(end);
  else runs.push({ side: segment.side, color, points: [{ x: segment.x0, y: segment.y0 }, end] });
}

function paintFillRuns(ctx: CanvasRenderingContext2D, runs: readonly FillRun[], yBase: number): void {
  const reach = runs.reduce((far, run) => run.points.reduce((max, point) => Math.max(max, Math.abs(point.y - yBase)), far), 0);
  if (reach === 0) return;
  const gradients = new Map<string, CanvasGradient>();
  for (const { side, color, points } of runs) {
    const key = `${side}:${color}`;
    let gradient = gradients.get(key);
    if (gradient === undefined) {
      gradient = ctx.createLinearGradient(0, yBase, 0, side === "top" ? yBase - reach : yBase + reach);
      gradient.addColorStop(0, withAlpha(color, 0));
      gradient.addColorStop(1, withAlpha(color, PEAK_FILL_ALPHA));
      gradients.set(key, gradient);
    }
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(points[0]!.x, yBase);
    for (const point of points) ctx.lineTo(point.x, point.y);
    ctx.lineTo(points.at(-1)!.x, yBase);
    ctx.closePath();
    ctx.fill();
  }
}

interface PlottedPoint {
  readonly x: number;
  readonly y: number;
  readonly v: number;
  readonly dim: boolean;
  readonly tone: string | undefined;
  connected: boolean;
}

export class BaselineOverlayView implements ICustomSeriesPaneView<Time, OverlayPoint, BaselineOverlayOptions> {
  private data: PaneRendererCustomData<Time, OverlayPoint> | null = null;
  private options: BaselineOverlayOptions | null = null;

  constructor(private baseValue = 1) {}

  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target, toY) =>
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          const { data, options } = this;
          if (!data?.visibleRange || !options) return;
          const yBase = toY(options.baseValue);
          if (yBase === null) return;

          const drawIsolated = (point: PlottedPoint): void => {
            const top = point.v >= options.baseValue;
            const color = point.tone ?? (top
              ? (point.dim && options.dimTopColor ? options.dimTopColor : options.topColor)
              : (point.dim && options.dimBottomColor ? options.dimBottomColor : options.bottomColor));
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(point.x, point.y, Math.max(1.5, options.lineWidth * 0.75), 0, 2 * Math.PI);
            ctx.fill();
          };

          ctx.save();
          ctx.globalAlpha = options.opacity;
          ctx.lineJoin = "round";
          ctx.lineCap = "butt";
          ctx.lineWidth = options.lineWidth;

          const fillRuns: FillRun[] = [];
          const strokes: { readonly segment: BaselineSegment; readonly color: string; readonly joined: boolean }[] = [];
          const isolated: PlottedPoint[] = [];
          let prev: PlottedPoint | null = null;

          for (let i = data.visibleRange.from; i < data.visibleRange.to; i++) {
            const bar = data.bars[i];
            const v = bar?.originalData.value;
            if (bar === undefined || v === undefined || !Number.isFinite(v)) {
              if (prev !== null && !prev.connected) isolated.push(prev);
              prev = null;
              continue;
            }
            const y = toY(v);
            if (y === null) {
              if (prev !== null && !prev.connected) isolated.push(prev);
              prev = null;
              continue;
            }
            if (bar.originalData.connect === false || bar.originalData.break) {
              if (prev !== null && !prev.connected) isolated.push(prev);
              prev = null;
            }
            const isDim = bar.originalData.dim === true;
            if (prev !== null) {
              let joined = prev.connected;
              prev.connected = true;
              const segments = splitBaselineSegment(prev.x, prev.y, prev.v, bar.x, y, v, options.baseValue, yBase);
              for (const seg of segments) {
                const color = bar.originalData.tone ?? (seg.side === "top"
                  ? (isDim && options.dimTopColor ? options.dimTopColor : options.topColor)
                  : (isDim && options.dimBottomColor ? options.dimBottomColor : options.bottomColor));
                extendFillRuns(fillRuns, seg, color, joined);
                strokes.push({ segment: seg, color, joined });
                joined = true;
              }
              prev = { x: bar.x, y, v, dim: isDim, tone: bar.originalData.tone, connected: true };
            } else {
              prev = { x: bar.x, y, v, dim: isDim, tone: bar.originalData.tone, connected: false };
            }
          }

          if (prev !== null && !prev.connected) isolated.push(prev);
          if (options.filled) paintFillRuns(ctx, fillRuns, yBase);
          const dash = dashPattern(options.lineStyle, options.lineWidth);
          if (dash.length > 0) ctx.setLineDash(dash);
          let travelled = 0;
          for (const { segment, color, joined } of strokes) {
            if (!joined) travelled = 0;
            ctx.lineDashOffset = travelled;
            travelled += Math.hypot(segment.x1 - segment.x0, segment.y1 - segment.y0);
            ctx.strokeStyle = color;
            ctx.beginPath();
            ctx.moveTo(segment.x0, segment.y0);
            ctx.lineTo(segment.x1, segment.y1);
            ctx.stroke();
          }
          isolated.forEach(drawIsolated);
          ctx.restore();
        }),
    };
  }

  update(data: PaneRendererCustomData<Time, OverlayPoint>, options: BaselineOverlayOptions): void {
    this.data = data;
    this.options = options;
    this.baseValue = options.baseValue;
  }

  priceValueBuilder(p: OverlayPoint): number[] {
    const v = p.value ?? p.base;
    return [this.baseValue, v];
  }

  isWhitespace(p: OverlayPoint | CustomSeriesWhitespaceData<Time>): p is CustomSeriesWhitespaceData<Time> {
    return !("base" in p);
  }

  defaultOptions(): BaselineOverlayOptions {
    return {
      ...customSeriesDefaultOptions,
      baseValue: 1,
      topColor: "",
      bottomColor: "",
      filled: true,
      lineWidth: 2,
      lineStyle: "solid",
      opacity: 1,
    };
  }
}

export function addBaselineOverlay(
  chart: IChartApi,
  options: SeriesPartialOptions<BaselineOverlayOptions>,
  pane: number,
): BaselineOverlaySeries {
  return chart.addCustomSeries(new BaselineOverlayView(options.baseValue ?? 1), options, pane);
}
