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
import { withAlpha } from "../theme";
import type { LineDash } from "./lineLook";

export interface OverlayPoint extends CustomData<Time> {
  value?: number;
  base: number;
  connect?: boolean;
  break?: true;
  dim?: true;
  tone?: string;
}

const HALO_WIDTH = 8;
const HALO_ALPHA = 0.18;
const TONE_FILL_ALPHA = 0.18;

export type OverlayLineStyle = LineDash;

export function dashPattern(style: OverlayLineStyle, width: number): number[] {
  switch (style) {
    case "solid":
      return [];
    case "dashed":
      return [4, 3];
    case "dotted":
      return [Math.max(1.5, width), Math.max(2.5, width * 1.5)];
  }
}

export interface OverlayOptions extends CustomSeriesOptions {
  lineWidth: number;
  halo: boolean;
  lineStyle: OverlayLineStyle;
  opacity: number;
  dimColor?: string;
  fillColor?: string;
}

export type OverlaySeries = ISeriesApi<"Custom", Time, OverlayPoint | WhitespaceData<Time>, OverlayOptions>;

export class OverlayLineView implements ICustomSeriesPaneView<Time, OverlayPoint, OverlayOptions> {
  constructor(private readonly priceOverlay = true) {}
  private data: PaneRendererCustomData<Time, OverlayPoint> | null = null;
  private options: OverlayOptions | null = null;

  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target, toY) =>
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const { data, options } = this;
          if (!data?.visibleRange || !options) return;

          const fillPass = (color: string): void => {
            let run: { x: number; y: number }[] = [];
            let tone: string | undefined;
            const flush = () => {
              if (run.length > 1) {
                ctx.fillStyle = tone === undefined ? color : withAlpha(tone, TONE_FILL_ALPHA);
                ctx.beginPath();
                ctx.moveTo(run[0]!.x, mediaSize.height);
                for (const point of run) ctx.lineTo(point.x, point.y);
                ctx.lineTo(run.at(-1)!.x, mediaSize.height);
                ctx.closePath();
                ctx.fill();
              }
              run = [];
            };
            ctx.save();
            for (let i = data.visibleRange!.from; i < data.visibleRange!.to; i++) {
              const bar = data.bars[i];
              const value = bar?.originalData.value;
              const y = bar === undefined || value === undefined ? null : toY(value);
              if (bar === undefined || y === null) continue;
              if (bar.originalData.break) flush();
              else if (bar.originalData.tone !== tone && run.length > 0) {
                const joint = run.at(-1)!;
                flush();
                run.push(joint);
              }
              tone = bar.originalData.tone;
              run.push({ x: bar.x, y });
            }
            flush();
            ctx.restore();
          };

          const strokePass = (wantDim: boolean, color: string, withHalo: boolean, tone: string | undefined): void => {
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
              if (isDim === wantDim && bar.originalData.tone === tone) {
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
            ctx.setLineDash?.(dashPattern(options.lineStyle, options.lineWidth));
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

          if (options.fillColor !== undefined) fillPass(options.fillColor);
          const tones = new Set<string | undefined>();
          for (let i = data.visibleRange.from; i < data.visibleRange.to; i++) tones.add(data.bars[i]?.originalData.tone);
          for (const tone of tones) {
            strokePass(false, tone ?? options.color, options.halo, tone);
            strokePass(true, tone ?? options.dimColor ?? options.color, false, tone);
          }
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
