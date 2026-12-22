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
import type { OverlayPoint } from "./overlayLine";

export interface BaselineOverlayOptions extends CustomSeriesOptions {
  baseValue: number;
  topColor: string;
  bottomColor: string;
  topFillColor: string;
  bottomFillColor: string;
  dimTopColor?: string;
  dimBottomColor?: string;
  dimTopFillColor?: string;
  dimBottomFillColor?: string;
  lineWidth: number;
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

interface PlottedPoint {
  readonly x: number;
  readonly y: number;
  readonly v: number;
  readonly dim: boolean;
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
            const color = top
              ? (point.dim && options.dimTopColor ? options.dimTopColor : options.topColor)
              : (point.dim && options.dimBottomColor ? options.dimBottomColor : options.bottomColor);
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

          let prev: PlottedPoint | null = null;

          for (let i = data.visibleRange.from; i < data.visibleRange.to; i++) {
            const bar = data.bars[i];
            const v = bar?.originalData.value;
            if (bar === undefined || v === undefined || !Number.isFinite(v)) {
              if (prev !== null && !prev.connected) drawIsolated(prev);
              prev = null;
              continue;
            }
            const y = toY(v);
            if (y === null) {
              if (prev !== null && !prev.connected) drawIsolated(prev);
              prev = null;
              continue;
            }
            if (bar.originalData.connect === false || bar.originalData.break) {
              if (prev !== null && !prev.connected) drawIsolated(prev);
              prev = null;
            }
            const isDim = bar.originalData.dim === true;
            if (prev !== null) {
              prev.connected = true;
              const segments = splitBaselineSegment(prev.x, prev.y, prev.v, bar.x, y, v, options.baseValue, yBase);
              for (const seg of segments) {
                const fill = seg.side === "top"
                  ? (isDim && options.dimTopFillColor ? options.dimTopFillColor : options.topFillColor)
                  : (isDim && options.dimBottomFillColor ? options.dimBottomFillColor : options.bottomFillColor);
                const stroke = seg.side === "top"
                  ? (isDim && options.dimTopColor ? options.dimTopColor : options.topColor)
                  : (isDim && options.dimBottomColor ? options.dimBottomColor : options.bottomColor);
                ctx.fillStyle = fill;
                ctx.beginPath();
                ctx.moveTo(seg.x0, seg.y0);
                ctx.lineTo(seg.x1, seg.y1);
                ctx.lineTo(seg.x1, yBase);
                ctx.lineTo(seg.x0, yBase);
                ctx.closePath();
                ctx.fill();

                ctx.strokeStyle = stroke;
                ctx.beginPath();
                ctx.moveTo(seg.x0, seg.y0);
                ctx.lineTo(seg.x1, seg.y1);
                ctx.stroke();
              }
              prev = { x: bar.x, y, v, dim: isDim, connected: true };
            } else {
              prev = { x: bar.x, y, v, dim: isDim, connected: false };
            }
          }

          if (prev !== null && !prev.connected) drawIsolated(prev);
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
      topFillColor: "",
      bottomFillColor: "",
      lineWidth: 2,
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
