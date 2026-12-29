import type {
  AutoscaleInfo,
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { toChartTime } from "../lib/time";
import { formatReplayClock } from "../replay/replayModel";
import type { ChartStyle } from "./settings";
import type { ThemeTokens } from "./theme";
import type { Point } from "./indicators/protocol";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export function optimalCandlestickWidth(barSpacing: number, pixelRatio: number): number {
  const specialFrom = 2.5;
  const specialTo = 4;
  if (barSpacing >= specialFrom && barSpacing <= specialTo) {
    return Math.floor(3 * pixelRatio);
  }
  const coeff = 1 - (0.2 * Math.atan(Math.max(specialTo, barSpacing) - specialTo)) / (Math.PI * 0.5);
  const res = Math.floor(barSpacing * coeff * pixelRatio);
  const scaledSpacing = Math.floor(barSpacing * pixelRatio);
  return Math.max(Math.floor(pixelRatio), Math.min(res, scaledSpacing));
}

export function optimalBarWidth(barSpacing: number, pixelRatio: number): number {
  return Math.floor(barSpacing * 0.3 * pixelRatio);
}

export interface TickReplayOverlayState {
  readonly active: boolean;
  readonly cursorBarT: UnixSeconds | null;
  readonly cursorSec: number | null;
  readonly formingGhost: Bar | null;
  readonly style: ChartStyle;
  readonly tokens: ThemeTokens;
}

export class TickReplayOverlay implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private state: TickReplayOverlayState | null = null;
  private cursorX: number | null = null;
  private axisWidth = 0;

  private readonly axisView: ISeriesPrimitiveAxisView = {
    coordinate: () => this.cursorX ?? -1,
    text: () => {
      const sec = this.state?.cursorSec;
      return sec !== null && sec !== undefined ? formatReplayClock(Math.floor(sec), false) : "";
    },
    textColor: () => this.state?.tokens.accentInk ?? "#000000",
    backColor: () => this.state?.tokens.accent ?? "transparent",
    visible: () =>
      this.state !== null
      && this.state.active
      && this.state.cursorSec !== null
      && this.cursorX !== null
      && this.cursorX >= 0
      && this.cursorX <= this.axisWidth,
  };

  private readonly axisViews: readonly ISeriesPrimitiveAxisView[] = [this.axisView];

  private readonly views: readonly IPrimitivePaneView[] = [
    {
      zOrder: () => "bottom",
      renderer: (): IPrimitivePaneRenderer => ({
        draw: (target: DrawTarget) => this.drawFormingGhost(target),
      }),
    },
    {
      zOrder: () => "top",
      renderer: (): IPrimitivePaneRenderer => ({
        draw: (target: DrawTarget) => this.drawCursorLine(target),
      }),
    },
  ];

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
    this.updateAllViews();
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
    this.cursorX = null;
  }

  setState(next: TickReplayOverlayState | null): void {
    this.state = next;
    this.updateAllViews();
    this.requestUpdate?.();
  }

  updateAllViews(): void {
    const chart = this.chart;
    const state = this.state;
    if (!chart || !state || !state.active || state.cursorBarT === null) {
      this.cursorX = null;
      this.axisWidth = 0;
      return;
    }
    const timeScale = chart.timeScale();
    this.axisWidth = timeScale.width();
    const x = timeScale.timeToCoordinate(toChartTime(state.cursorBarT));
    this.cursorX = x !== null && Number.isFinite(x) ? x : null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  autoscaleInfo(startTimePoint: Logical, endTimePoint: Logical): AutoscaleInfo | null {
    const chart = this.chart;
    const state = this.state;
    if (!chart || !state || !state.active || state.formingGhost === null) return null;
    if (state.style !== "candle" && state.style !== "bar") return null;
    const idx = chart.timeScale().timeToIndex(toChartTime(state.formingGhost.t), false);
    if (idx === null || idx < startTimePoint || idx > endTimePoint) return null;
    return {
      priceRange: {
        minValue: state.formingGhost.l,
        maxValue: state.formingGhost.h,
      },
    };
  }

  private drawFormingGhost(target: DrawTarget): void {
    const chart = this.chart;
    const series = this.series;
    const state = this.state;
    if (!chart || !series || !state || !state.active || state.formingGhost === null) return;
    if (state.style !== "candle" && state.style !== "bar") return;

    const ghost = state.formingGhost;
    const timeScale = chart.timeScale();
    const x = timeScale.timeToCoordinate(toChartTime(ghost.t));
    if (x === null || !Number.isFinite(x)) return;
    const oY = series.priceToCoordinate(ghost.o);
    const hY = series.priceToCoordinate(ghost.h);
    const lY = series.priceToCoordinate(ghost.l);
    const cY = series.priceToCoordinate(ghost.c);
    if (oY === null || hY === null || lY === null || cY === null) return;

    const barSpacing = timeScale.options().barSpacing;
    const color = ghost.c >= ghost.o ? state.tokens.candleUpDim : state.tokens.candleDownDim;

    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr }) => {
      const center = Math.round(x * hpr);
      const topWick = Math.round(hY * vpr);
      const bottomWick = Math.round(lY * vpr);
      const openPx = Math.round(oY * vpr);
      const closePx = Math.round(cY * vpr);
      ctx.save();
      ctx.fillStyle = color;

      if (state.style === "candle") {
        const wickWidth = Math.max(1, Math.floor(hpr));
        let barWidth = optimalCandlestickWidth(barSpacing, hpr);
        if (barWidth >= 2 && (wickWidth % 2) !== (barWidth % 2)) {
          barWidth--;
        }
        const wickLeft = center - Math.floor(wickWidth / 2);
        ctx.fillRect(wickLeft, topWick, wickWidth, Math.max(1, bottomWick - topWick + 1));
        const bodyLeft = center - Math.floor(barWidth / 2);
        const bodyTop = Math.min(openPx, closePx);
        const bodyHeight = Math.max(1, Math.abs(closePx - openPx));
        ctx.fillRect(bodyLeft, bodyTop, barWidth, bodyHeight);
      } else {
        const stemWidth = Math.max(1, Math.floor(optimalBarWidth(barSpacing, hpr)));
        const tickLen = Math.max(1, Math.floor(barSpacing * 0.4 * hpr));
        const stemLeft = center - Math.floor(stemWidth / 2);
        ctx.fillRect(stemLeft, topWick, stemWidth, Math.max(1, bottomWick - topWick + 1));
        ctx.fillRect(stemLeft - tickLen, openPx - Math.floor(stemWidth / 2), tickLen, stemWidth);
        ctx.fillRect(stemLeft + stemWidth, closePx - Math.floor(stemWidth / 2), tickLen, stemWidth);
      }

      ctx.restore();
    });
  }

  private drawCursorLine(target: DrawTarget): void {
    const state = this.state;
    const x = this.cursorX;
    if (!state || !state.active || x === null || x < 0 || x > this.axisWidth) return;
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hpr }) => {
      const lineWidth = Math.max(1, Math.floor(hpr));
      const at = Math.round(x * hpr) + (lineWidth % 2) / 2;
      ctx.save();
      ctx.strokeStyle = state.tokens.accent;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash([Math.max(1, Math.round(4 * hpr)), Math.max(1, Math.round(3 * hpr))]);
      ctx.beginPath();
      ctx.moveTo(at, 0);
      ctx.lineTo(at, bitmapSize.height);
      ctx.stroke();
      ctx.restore();
    });
  }
}

export class VolumeFormingGhost implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private ghost: Point | null = null;
  private tokens: ThemeTokens | null = null;

  private readonly views: readonly IPrimitivePaneView[] = [{
    zOrder: () => "bottom",
    renderer: (): IPrimitivePaneRenderer => ({
      draw: (target: DrawTarget) => this.draw(target),
    }),
  }];

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  setState(ghost: Point | null, tokens: ThemeTokens): void {
    this.ghost = ghost;
    this.tokens = tokens;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  autoscaleInfo(startTimePoint: Logical, endTimePoint: Logical): AutoscaleInfo | null {
    const chart = this.chart;
    const ghost = this.ghost;
    if (!chart || !ghost || !(ghost.v > 0)) return null;
    const idx = chart.timeScale().timeToIndex(toChartTime(ghost.t), false);
    if (idx === null || idx < startTimePoint || idx > endTimePoint) return null;
    return {
      priceRange: {
        minValue: 0,
        maxValue: ghost.v,
      },
    };
  }

  private draw(target: DrawTarget): void {
    const chart = this.chart;
    const series = this.series;
    const ghost = this.ghost;
    const tokens = this.tokens;
    if (!chart || !series || !ghost || !tokens || !(ghost.v > 0)) return;
    const timeScale = chart.timeScale();
    const x = timeScale.timeToCoordinate(toChartTime(ghost.t));
    if (x === null || !Number.isFinite(x)) return;
    const topY = series.priceToCoordinate(ghost.v);
    const baseY = series.priceToCoordinate(0);
    if (topY === null || baseY === null) return;
    const barSpacing = timeScale.options().barSpacing;
    const color = ghost.up !== false ? tokens.candleUpVolDim : tokens.candleDownVolDim;

    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hpr, verticalPixelRatio: vpr }) => {
      const center = Math.round(x * hpr);
      const width = optimalCandlestickWidth(barSpacing, hpr);
      const left = center - Math.floor(width / 2);
      const top = Math.round(Math.min(topY, baseY) * vpr);
      const bottom = Math.round(Math.max(topY, baseY) * vpr);
      ctx.save();
      ctx.fillStyle = color;
      ctx.fillRect(left, top, width, Math.max(1, bottom - top));
      ctx.restore();
    });
  }
}
