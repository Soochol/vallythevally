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

export interface OverlayPoint extends CustomData<Time> {
  value?: number;
  base: number;
  connect?: boolean;
  break?: true;
  dim?: true;
}

const HALO_WIDTH = 8;
const HALO_ALPHA = 0.18;

export type OverlayLineStyle = "solid" | "dashed";

export interface OverlayOptions extends CustomSeriesOptions {
  lineWidth: number;
  halo: boolean;
  lineStyle: OverlayLineStyle;
  opacity: number;
  dimColor?: string;
}

export type OverlaySeries = ISeriesApi<"Custom", Time, OverlayPoint | WhitespaceData<Time>, OverlayOptions>;

export class OverlayLineView implements ICustomSeriesPaneView<Time, OverlayPoint, OverlayOptions> {
  constructor(private readonly priceOverlay = true) {}
  private data: PaneRendererCustomData<Time, OverlayPoint> | null = null;
  private options: OverlayOptions | null = null;

  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target, toY) =>
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          const { data, options } = this;
          if (!data?.visibleRange || !options) return;

          const strokePass = (wantDim: boolean, color: string, withHalo: boolean): void => {
            ctx.beginPath();
            let hasDraw = false;
            let prevX: number | null = null;
            let prevY: number | null = null;
            let penAtPrev = false;

            for (let i = data.visibleRange!.from; i < data.visibleRange!.to; i++) {
              const bar = data.bars[i];
              const v = bar?.originalData.value;
              if (bar === undefined || v === undefined) continue;
              const y = toY(v);
              if (y === null) continue;
              if (bar.originalData.connect === false || bar.originalData.break) {
                prevX = null;
                prevY = null;
                penAtPrev = false;
              }
              const isDim = bar.originalData.dim === true;
              if (isDim === wantDim) {
                if (prevX !== null && prevY !== null) {
                  if (!penAtPrev) ctx.moveTo(prevX, prevY);
                  ctx.lineTo(bar.x, y);
                  hasDraw = true;
                  penAtPrev = true;
                } else {
                  ctx.moveTo(bar.x, y);
                  penAtPrev = true;
                }
                if (bar.originalData.connect !== undefined) {
                  ctx.moveTo(bar.x + 2, y);
                  ctx.arc(bar.x, y, 2, 0, 2 * Math.PI);
                  ctx.moveTo(bar.x, y);
                  hasDraw = true;
                  penAtPrev = true;
                }
              } else {
                penAtPrev = false;
              }
              prevX = bar.x;
              prevY = y;
            }
            if (!hasDraw) return;
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineJoin = "round";
            ctx.lineCap = "butt";
            ctx.setLineDash?.(options.lineStyle === "dashed" ? [4, 3] : []);
            if (withHalo) {
              ctx.save();
              ctx.globalAlpha = HALO_ALPHA;
              ctx.lineWidth = HALO_WIDTH;
              ctx.stroke();
              ctx.restore();
            }
            ctx.globalAlpha = options.opacity;
            ctx.lineWidth = options.lineWidth;
            ctx.stroke();
            ctx.restore();
          };

          strokePass(false, options.color, options.halo);
          strokePass(true, options.dimColor ?? options.color, false);
        }),
    };
  }

  update(data: PaneRendererCustomData<Time, OverlayPoint>, options: OverlayOptions): void {
    this.data = data;
    this.options = options;
  }

  priceValueBuilder(p: OverlayPoint): number[] {
    if (!this.priceOverlay) return [p.value ?? p.base];
    return p.value === undefined ? [p.base] : [p.value, p.base];
  }

  isWhitespace(p: OverlayPoint | CustomSeriesWhitespaceData<Time>): p is CustomSeriesWhitespaceData<Time> {
    return !("base" in p);
  }

  defaultOptions(): OverlayOptions {
    return { ...customSeriesDefaultOptions, lineWidth: 1, halo: false, lineStyle: "solid", opacity: 1 };
  }
}

export function addOverlayLine(chart: IChartApi, options: SeriesPartialOptions<OverlayOptions>, pane: number, priceOverlay = true): OverlaySeries {
  return chart.addCustomSeries(new OverlayLineView(priceOverlay), options, pane);
}
