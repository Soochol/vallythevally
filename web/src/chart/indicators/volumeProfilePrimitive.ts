import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { IndicatorConfig } from "../settings";
import { resolvePartColor, signedTokens, type ThemeTokens } from "../theme";
import { toChartTime } from "../../lib/time";
import type { VolumeProfileSpec } from "./kinds";
import {
  buildVolumeProfilePlacements,
  type LogicalIndexRange,
  type VolumeProfilePlacement,
} from "./volumeProfile";

export interface VolumeProfileLayer {
  readonly id: string;
  readonly spec: VolumeProfileSpec;
  readonly style: IndicatorConfig["style"];
  readonly preview: boolean;
}

export interface VolumeProfileHost {
  bars(): readonly Bar[];
  tokens(): ThemeTokens;
  period(): Period;
  layers(): readonly VolumeProfileLayer[];
}

export interface VolumeProfileGeometry {
  readonly bitmapWidth: number;
  readonly horizontalPixelRatio: number;
  readonly verticalPixelRatio: number;
  readonly barSpacing: number;
  priceToY(price: number): number | null;
  indexToX(index: number): number | null;
}

export interface VolumeProfilePalette {
  readonly pocColor: string;
  readonly buyColor: string;
  readonly sellColor: string;
  readonly showDelta: boolean;
  readonly preview: boolean;
}

interface PlacementCacheEntry {
  readonly bars: readonly Bar[];
  readonly barsLen: number;
  readonly firstT: number;
  readonly lastT: number;
  readonly lastO: number;
  readonly lastH: number;
  readonly lastL: number;
  readonly lastC: number;
  readonly lastV: number;
  readonly period: Period;
  readonly mode: VolumeProfileSpec["mode"];
  readonly bins: number;
  readonly valueAreaPct: number;
  readonly visFrom: number;
  readonly visTo: number;
  readonly placements: readonly VolumeProfilePlacement[];
}

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const DELTA_VA_ALPHA = 0.56;
const DELTA_OUTSIDE_ALPHA = 0.22;
const SINGLE_VA_ALPHA = 0.48;
const SINGLE_OUTSIDE_ALPHA = 0.18;
const VA_BOUNDARY_ALPHA = 0.6;
const POC_LINE_ALPHA = 0.95;

export function drawVolumeProfilePlacement(
  ctx: CanvasRenderingContext2D,
  placement: VolumeProfilePlacement,
  geom: VolumeProfileGeometry,
  palette: VolumeProfilePalette,
): void {
  const { result } = placement;
  if (result.totalVol <= 0 || result.maxBinVol <= 0 || result.bins.length === 0) return;

  const hpr = geom.horizontalPixelRatio;
  const vpr = geom.verticalPixelRatio;

  let align: "right" | "left";
  let anchorX: number;
  let maxBarWidth: number;
  let lineLeft: number;
  let lineRight: number;

  if (placement.kind === "rightEdge") {
    align = "right";
    anchorX = geom.bitmapWidth;
    maxBarWidth = Math.min(geom.bitmapWidth * 0.3, Math.max(24 * hpr, geom.bitmapWidth * 0.25));
    lineLeft = 0;
    lineRight = geom.bitmapWidth;
  } else {
    const startCoord = geom.indexToX(placement.startIdx);
    const endCoord = geom.indexToX(placement.endIdx);
    if (startCoord === null || endCoord === null) return;
    const halfSpacing = (geom.barSpacing / 2) * hpr;
    const leftX = Math.min(startCoord, endCoord) - halfSpacing;
    const rightX = Math.max(startCoord, endCoord) + halfSpacing;
    if (rightX <= 0 || leftX >= geom.bitmapWidth) return;
    const visibleLeft = Math.max(0, leftX);
    const visibleRight = Math.min(geom.bitmapWidth, rightX);
    if (visibleRight <= visibleLeft) return;
    const spanWidth = Math.max(1, rightX - leftX);
    const visibleSpanWidth = Math.max(1, visibleRight - visibleLeft);
    align = "left";
    anchorX = visibleLeft;
    maxBarWidth = Math.min(visibleSpanWidth * 0.45, Math.max(2 * hpr, Math.min(spanWidth * 0.38, geom.bitmapWidth * 0.25)));
    lineLeft = visibleLeft;
    lineRight = visibleRight;
  }

  ctx.save();

  for (const bin of result.bins) {
    if (!(bin.totalVol > 0)) continue;
    const yLow = geom.priceToY(bin.low);
    const yHigh = geom.priceToY(bin.high);
    if (yLow === null || yHigh === null) continue;

    const top = Math.min(yLow, yHigh);
    const bottom = Math.max(yLow, yHigh);
    const rawHeight = bottom - top;

    let barY: number;
    let barHeight: number;
    if (bin.low === bin.high || rawHeight === 0) {
      barHeight = Math.max(2, Math.round(3 * vpr));
      barY = top - barHeight / 2;
    } else {
      const gap = rawHeight >= 3 * vpr ? Math.max(1, Math.round(vpr)) : 0;
      barHeight = Math.max(1, rawHeight - gap);
      barY = top + gap / 2;
    }

    const barWidth = Math.max(1, (bin.totalVol / result.maxBinVol) * maxBarWidth);

    if (palette.showDelta) {
      const buyRatio = Math.min(1, Math.max(0, bin.buyVol / bin.totalVol));
      const buyWidth = barWidth * buyRatio;
      const sellWidth = barWidth - buyWidth;
      ctx.globalAlpha = bin.inValueArea ? DELTA_VA_ALPHA : DELTA_OUTSIDE_ALPHA;
      if (align === "right") {
        if (sellWidth > 0) {
          ctx.fillStyle = palette.sellColor;
          ctx.fillRect(anchorX - barWidth, barY, sellWidth, barHeight);
        }
        if (buyWidth > 0) {
          ctx.fillStyle = palette.buyColor;
          ctx.fillRect(anchorX - buyWidth, barY, buyWidth, barHeight);
        }
      } else {
        if (buyWidth > 0) {
          ctx.fillStyle = palette.buyColor;
          ctx.fillRect(anchorX, barY, buyWidth, barHeight);
        }
        if (sellWidth > 0) {
          ctx.fillStyle = palette.sellColor;
          ctx.fillRect(anchorX + buyWidth, barY, sellWidth, barHeight);
        }
      }
    } else {
      ctx.globalAlpha = bin.inValueArea ? SINGLE_VA_ALPHA : SINGLE_OUTSIDE_ALPHA;
      ctx.fillStyle = palette.pocColor;
      const x = align === "right" ? anchorX - barWidth : anchorX;
      ctx.fillRect(x, barY, barWidth, barHeight);
    }
  }

  ctx.strokeStyle = palette.pocColor;
  ctx.globalAlpha = VA_BOUNDARY_ALPHA;
  ctx.lineWidth = Math.max(1, vpr);
  ctx.setLineDash([4 * hpr, 3 * hpr]);
  if (result.vahPrice !== null) {
    const yVah = geom.priceToY(result.vahPrice);
    if (yVah !== null) {
      ctx.beginPath();
      ctx.moveTo(lineLeft, yVah);
      ctx.lineTo(lineRight, yVah);
      ctx.stroke();
    }
  }
  if (result.valPrice !== null) {
    const yVal = geom.priceToY(result.valPrice);
    if (yVal !== null) {
      ctx.beginPath();
      ctx.moveTo(lineLeft, yVal);
      ctx.lineTo(lineRight, yVal);
      ctx.stroke();
    }
  }

  ctx.setLineDash([]);
  if (result.pocPrice !== null) {
    const yPoc = geom.priceToY(result.pocPrice);
    if (yPoc !== null) {
      ctx.globalAlpha = POC_LINE_ALPHA;
      ctx.lineWidth = Math.max(1, (palette.preview ? 2 : 1.5) * vpr);
      ctx.beginPath();
      ctx.moveTo(lineLeft, yPoc);
      ctx.lineTo(lineRight, yPoc);
      ctx.stroke();
    }
  }

  ctx.restore();
}

export function drawVolumeProfileLayer(
  ctx: CanvasRenderingContext2D,
  placements: readonly VolumeProfilePlacement[],
  geom: VolumeProfileGeometry,
  palette: VolumeProfilePalette,
): void {
  for (const placement of placements) {
    drawVolumeProfilePlacement(ctx, placement, geom, palette);
  }
}

export class VolumeProfileOverlay implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private views: IPrimitivePaneView[] = [];
  private readonly cache = new Map<string, PlacementCacheEntry>();

  constructor(private readonly host: VolumeProfileHost) {}

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.chart = chart;
    this.series = series;
    this.requestUpdate = requestUpdate;
    this.syncViews();
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
    this.views = [];
    this.cache.clear();
  }

  updateAllViews(): void {
    this.syncViews();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  redraw(): void {
    this.syncViews();
    this.requestUpdate?.();
  }

  private syncViews(): void {
    const layers = this.host.layers();
    if (layers.length === 0) {
      this.cache.clear();
      if (this.views.length > 0) this.views = [];
      return;
    }
    const activeIds = new Set(layers.map((layer) => layer.id));
    for (const id of this.cache.keys()) {
      if (!activeIds.has(id)) this.cache.delete(id);
    }
    this.views = layers.map((layer) => {
      const renderer: IPrimitivePaneRenderer = {
        draw: (target: DrawTarget) => this.drawLayer(target, layer),
      };
      return {
        zOrder: () => "bottom" as const,
        renderer: () => renderer,
      };
    });
  }

  private placementsFor(
    layer: VolumeProfileLayer,
    bars: readonly Bar[],
    period: Period,
    visibleRange: LogicalIndexRange,
  ): readonly VolumeProfilePlacement[] {
    const first = bars[0]!;
    const last = bars[bars.length - 1]!;
    const visFrom = Math.max(0, Math.floor(visibleRange.from));
    const visTo = Math.min(bars.length - 1, Math.ceil(visibleRange.to));
    const hit = this.cache.get(layer.id);
    if (
      hit &&
      hit.bars === bars &&
      hit.barsLen === bars.length &&
      hit.firstT === first.t &&
      hit.lastT === last.t &&
      hit.lastO === last.o &&
      hit.lastH === last.h &&
      hit.lastL === last.l &&
      hit.lastC === last.c &&
      hit.lastV === last.v &&
      hit.period === period &&
      hit.mode === layer.spec.mode &&
      hit.bins === layer.spec.bins &&
      hit.valueAreaPct === layer.spec.valueAreaPct &&
      hit.visFrom === visFrom &&
      hit.visTo === visTo
    ) {
      return hit.placements;
    }
    const placements = buildVolumeProfilePlacements(bars, layer.spec, period, { from: visFrom, to: visTo });
    this.cache.set(layer.id, {
      bars,
      barsLen: bars.length,
      firstT: first.t,
      lastT: last.t,
      lastO: last.o,
      lastH: last.h,
      lastL: last.l,
      lastC: last.c,
      lastV: last.v,
      period,
      mode: layer.spec.mode,
      bins: layer.spec.bins,
      valueAreaPct: layer.spec.valueAreaPct,
      visFrom,
      visTo,
      placements,
    });
    return placements;
  }

  private drawLayer(target: DrawTarget, layer: VolumeProfileLayer): void {
    const chart = this.chart;
    const series = this.series;
    if (!chart || !series) return;
    const bars = this.host.bars();
    if (bars.length === 0) return;
    const timeScale = chart.timeScale();
    const range = timeScale.getVisibleLogicalRange();
    if (!range) return;
    const placements = this.placementsFor(layer, bars, this.host.period(), { from: range.from, to: range.to });
    if (placements.length === 0) return;

    const tokens = this.host.tokens();
    const side = signedTokens(tokens, layer.style.sign);
    const palette: VolumeProfilePalette = {
      pocColor: resolvePartColor(layer, "vpPoc", tokens),
      buyColor: side.up,
      sellColor: side.down,
      showDelta: layer.spec.showDelta,
      preview: layer.preview,
    };
    const barSpacing = timeScale.options().barSpacing;

    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
      const geom: VolumeProfileGeometry = {
        bitmapWidth: bitmapSize.width,
        horizontalPixelRatio,
        verticalPixelRatio,
        barSpacing,
        priceToY(price) {
          const coord = series.priceToCoordinate(price);
          return coord === null ? null : coord * verticalPixelRatio;
        },
        indexToX(index) {
          const bar = bars[index];
          if (!bar) return null;
          const coord = timeScale.timeToCoordinate(toChartTime(bar.t)) ?? timeScale.logicalToCoordinate(index as Logical);
          return coord === null ? null : coord * horizontalPixelRatio;
        },
      };
      drawVolumeProfileLayer(context, placements, geom, palette);
    });
  }
}
