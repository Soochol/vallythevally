import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  ITimeScaleApi,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import { isIntraday, toChartTime } from "../lib/time";
import type { LogicalRange } from "./chartViewport";
import { dayInterval } from "./jumpDate";
import type { ThemeTokens } from "./theme";

export const MATCHED_DAY_FOLLOW_BARS = 10;
export const MIN_BAND_WIDTH_PX = 3;

export type BandTimeScale = Pick<ITimeScaleApi<Time>, "timeToCoordinate" | "width" | "options">;
type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export function findMatchedBarIndex(bars: readonly Pick<Bar, "t">[], matchedDay: KstDate, period: Period): number {
  if (isIntraday(period) || bars.length === 0) return -1;
  const interval = dayInterval(matchedDay);
  if (!Number.isFinite(interval.end)) return -1;
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t < interval.end) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export interface PositionMatchedDayInput {
  readonly bars: readonly Pick<Bar, "t">[];
  readonly matchedDay: KstDate;
  readonly period: Period;
  readonly currentRange: LogicalRange | null;
  readonly fallbackSpan: number;
  readonly rightOffset: number;
  readonly timeToIndex: (time: Time) => number | null;
  readonly followBars?: number;
}

export function positionMatchedDayRange(input: PositionMatchedDayInput): LogicalRange | null {
  const matchIdx = findMatchedBarIndex(input.bars, input.matchedDay, input.period);
  if (matchIdx < 0) return null;
  const followBars = input.followBars ?? MATCHED_DAY_FOLLOW_BARS;
  const endIdx = Math.min(matchIdx + followBars, input.bars.length - 1);
  const endBar = input.bars[endIdx];
  if (!endBar) return null;
  const endLogical = input.timeToIndex(toChartTime(endBar.t));
  if (endLogical === null || !Number.isFinite(endLogical)) return null;
  const span =
    input.currentRange !== null &&
    Number.isFinite(input.currentRange.from) &&
    Number.isFinite(input.currentRange.to) &&
    input.currentRange.to > input.currentRange.from
      ? input.currentRange.to - input.currentRange.from
      : Math.max(1, input.fallbackSpan);
  const rightOffset = Number.isFinite(input.rightOffset) ? Math.max(0, input.rightOffset) : 0;
  const to = endLogical + rightOffset;
  return { from: to - span, to };
}

export function matchedDayBandWidth(
  bars: readonly Pick<Bar, "t">[],
  index: number,
  x: number,
  timeScale: Pick<BandTimeScale, "timeToCoordinate" | "options">,
): number {
  const prevBar = index > 0 ? bars[index - 1] : undefined;
  const nextBar = index + 1 < bars.length ? bars[index + 1] : undefined;
  const prevX = prevBar ? timeScale.timeToCoordinate(toChartTime(prevBar.t)) : null;
  const nextX = nextBar ? timeScale.timeToCoordinate(toChartTime(nextBar.t)) : null;
  const prevGap = prevX !== null && Number.isFinite(prevX) ? Math.abs(x - prevX) : null;
  const nextGap = nextX !== null && Number.isFinite(nextX) ? Math.abs(nextX - x) : null;
  const spacing =
    prevGap !== null && nextGap !== null
      ? Math.min(prevGap, nextGap)
      : prevGap ?? nextGap ?? timeScale.options().barSpacing;
  return Math.max(MIN_BAND_WIDTH_PX, Number.isFinite(spacing) ? spacing : MIN_BAND_WIDTH_PX);
}

interface PlacedBand {
  readonly x: number;
  readonly width: number;
  readonly axisWidth: number;
  readonly label: KstDate;
}

export interface MatchedDayBandHost {
  readonly bars: () => readonly Pick<Bar, "t">[];
  readonly period: () => Period;
  readonly timeScale?: () => BandTimeScale;
}

export class MatchedDayBandPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private matchedDay: KstDate | null = null;
  private tokens: Pick<ThemeTokens, "dayBand" | "onData" | "accent">;
  private placed: PlacedBand | null = null;

  private readonly axisView: ISeriesPrimitiveAxisView = {
    coordinate: () => this.placed?.x ?? -1,
    text: () => this.placed?.label ?? "",
    textColor: () => this.tokens.onData,
    backColor: () => this.tokens.accent,
    visible: () => this.placed !== null && this.placed.x >= 0 && this.placed.x <= this.placed.axisWidth,
  };

  private readonly views: readonly IPrimitivePaneView[] = [{
    zOrder: () => "bottom",
    renderer: (): IPrimitivePaneRenderer => ({
      draw: (target: DrawTarget) => this.draw(target),
    }),
  }];

  constructor(
    private readonly host: MatchedDayBandHost,
    tokens: Pick<ThemeTokens, "dayBand" | "onData" | "accent">,
  ) {
    this.tokens = tokens;
  }

  attached({ chart, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.chart = chart;
    this.requestUpdate = requestUpdate;
    this.updateAllViews();
  }

  detached(): void {
    this.chart = null;
    this.requestUpdate = null;
    this.placed = null;
  }

  setMatchedDay(day: KstDate | null): void {
    this.matchedDay = day;
    this.refresh();
  }

  setTheme(tokens: Pick<ThemeTokens, "dayBand" | "onData" | "accent">): void {
    this.tokens = tokens;
    this.refresh();
  }

  refresh(): void {
    this.updateAllViews();
    this.requestUpdate?.();
  }

  updateAllViews(): void {
    this.placed = this.locate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.placed ? [this.axisView] : [];
  }

  private locate(): PlacedBand | null {
    const day = this.matchedDay;
    if (day === null) return null;
    const scale = this.chart?.timeScale() ?? this.host.timeScale?.() ?? null;
    if (!scale) return null;
    const bars = this.host.bars();
    const index = findMatchedBarIndex(bars, day, this.host.period());
    if (index < 0) return null;
    const bar = bars[index];
    if (!bar) return null;
    const x = scale.timeToCoordinate(toChartTime(bar.t));
    if (x === null || !Number.isFinite(x)) return null;
    const width = matchedDayBandWidth(bars, index, x, scale);
    return { x, width, axisWidth: scale.width(), label: day };
  }

  private draw(target: DrawTarget): void {
    const placed = this.placed;
    if (!placed) return;
    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio }) => {
      const left = Math.round((placed.x - placed.width / 2) * horizontalPixelRatio);
      const right = Math.round((placed.x + placed.width / 2) * horizontalPixelRatio);
      const width = Math.max(1, right - left);
      context.save();
      context.fillStyle = this.tokens.dayBand;
      context.fillRect(left, 0, width, bitmapSize.height);
      context.restore();
    });
  }
}
