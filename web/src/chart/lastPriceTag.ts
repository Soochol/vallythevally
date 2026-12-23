import {
  type AutoscaleInfo,
  type IChartApiBase,
  type IPrimitivePaneRenderer,
  type ISeriesApi,
  type ISeriesPrimitive,
  type ISeriesPrimitiveAxisView,
  type Logical,
  MismatchDirection,
  type SeriesType,
  type Time,
} from "lightweight-charts";
import type { Quote } from "../api/generated/Quote";
import type { ThemeTokens } from "./theme";

export const LAST_PRICE_LINE_OPACITY = 0.55;

export function lastPriceColor(seriesColor: string, tokens: Pick<ThemeTokens, "up" | "down" | "candleUp" | "candleDown">): string {
  if (seriesColor === tokens.candleUp) return tokens.up;
  if (seriesColor === tokens.candleDown) return tokens.down;
  return seriesColor;
}

export interface LastPriceOverride {
  readonly price: number;
  readonly color: string;
  readonly expected: boolean;
}

export function expectedPriceOverride({ price, change }: Pick<Quote, "price" | "change">, tokens: Pick<ThemeTokens, "candleUp" | "candleDown" | "text2">): LastPriceOverride {
  return { price, color: change > 0 ? tokens.candleUp : change < 0 ? tokens.candleDown : tokens.text2, expected: true };
}

export function lastDataOf(series: ISeriesApi<SeriesType, Time>) {
  return series.dataByIndex(Number.MAX_SAFE_INTEGER, MismatchDirection.NearestLeft);
}

export interface LastPriceHost {
  text(price: number): string;
  textColor(): string;
  color(seriesColor: string): string;
  hidden?(): boolean;
  override?(): LastPriceOverride | null;
}

interface Placed {
  y: number;
  text: string;
  color: string;
}

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export class LastPriceTag implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private placed: Placed | null = null;

  private readonly axisView: ISeriesPrimitiveAxisView = {
    coordinate: () => this.placed?.y ?? -1,
    text: () => this.placed?.text ?? "",
    textColor: () => this.host.textColor(),
    backColor: () => this.placed?.color ?? "transparent",
    visible: () => this.placed !== null,
    tickVisible: () => false,
  };

  private readonly axisViews = [this.axisView];

  private readonly lineViews = [{
    zOrder: () => "normal" as const,
    renderer: (): IPrimitivePaneRenderer => ({
      draw: (target: DrawTarget) => this.drawLine(target),
    }),
  }];

  constructor(private readonly host: LastPriceHost) {}

  attached({ chart, series }: { chart: IChartApiBase<Time>; series: ISeriesApi<SeriesType, Time> }): void {
    this.chart = chart;
    this.series = series;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.placed = null;
  }

  autoscaleInfo(startTimePoint: Logical, endTimePoint: Logical): AutoscaleInfo | null {
    const { chart, series } = this;
    if (!chart || !series || this.host.hidden?.()) return null;
    const override = this.host.override?.();
    if (!override?.expected) return null;
    const last = lastDataOf(series);
    const index = last === null ? null : chart.timeScale().timeToIndex(last.time, false);
    if (index === null || index < startTimePoint || index > endTimePoint) return null;
    return { priceRange: { minValue: override.price, maxValue: override.price } };
  }

  updateAllViews(): void {
    this.placed = this.locate();
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  paneViews() {
    return this.lineViews;
  }

  private locate(): Placed | null {
    const series = this.series;
    if (!series || this.host.hidden?.()) return null;
    const override = this.host.override?.();
    if (override) {
      const y = series.priceToCoordinate(override.price);
      const text = override.expected ? `${this.host.text(override.price)}*` : this.host.text(override.price);
      return y === null ? null : { y, text, color: this.host.color(override.color) };
    }
    const last = series.lastValueData(false);
    if (last.noData) return null;
    const y = series.priceToCoordinate(last.price);
    return y === null ? null : { y, text: this.host.text(last.price), color: this.host.color(last.color) };
  }

  private drawLine(target: DrawTarget): void {
    const placed = this.placed;
    if (!placed) return;
    target.useBitmapCoordinateSpace(({ context, bitmapSize, verticalPixelRatio }) => {
      const thickness = Math.max(1, Math.round(verticalPixelRatio));
      const top = Math.round(placed.y * verticalPixelRatio - thickness / 2);
      context.globalAlpha = LAST_PRICE_LINE_OPACITY;
      context.fillStyle = placed.color;
      context.fillRect(0, top, bitmapSize.width, thickness);
      context.globalAlpha = 1;
    });
  }
}
