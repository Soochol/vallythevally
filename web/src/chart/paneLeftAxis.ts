import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { contrastRatioHex } from "../lib/colorContrast";
import { PANE_LEFT_AXIS_WIDTH } from "./axisFormat";
import type { ThemeTokens } from "./theme";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type Series = ISeriesApi<SeriesType, Time>;

const TEXT_INSET = 6;
const TICK_SPACING_IN_FONT_SIZES = 2.5;
const LABEL_PADDING = 3;
const BAND_TOP_MAX = 0.5;
const STEP_MULTIPLES = [1, 2, 2.5, 5, 10] as const;

export interface PaneLeftAxisContent {
  readonly series: Series;
  readonly legendBottom: number;
}

export interface PaneLeftAxisSource {
  contentAt(paneIndex: number): PaneLeftAxisContent | null;
  tokens(): ThemeTokens;
}

export function axisTickValues(low: number, high: number, maxCount: number): number[] {
  const span = high - low;
  if (!Number.isFinite(span) || span <= 0 || maxCount < 1) return [];
  const rough = span / maxCount;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = magnitude * (STEP_MULTIPLES.find((multiple) => multiple * magnitude >= rough) ?? 10);
  const first = Math.ceil(low / step);
  const last = Math.floor(high / step);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => (first + i) * step);
}

export class PaneLeftAxes {
  private readonly attached = new WeakMap<Series, PaneLeftAxis>();
  private crosshair: { readonly paneIndex: number; readonly y: number } | null = null;

  constructor(private readonly chart: IChartApi, private readonly source: PaneLeftAxisSource) {
    chart.subscribeCrosshairMove(({ point, paneIndex }) => {
      this.crosshair = point && paneIndex !== undefined ? { paneIndex, y: point.y } : null;
    });
  }

  sync(): void {
    this.chart.panes().forEach((_, paneIndex) => {
      const series = this.source.contentAt(paneIndex)?.series;
      if (!series) return;
      const existing = this.attached.get(series);
      if (existing) return existing.redraw();
      const axis = new PaneLeftAxis((target) => this.draw(target, series));
      this.attached.set(series, axis);
      series.attachPrimitive(axis);
    });
  }

  private draw(target: Target, series: Series): void {
    const paneIndex = series.getPane().paneIndex();
    const content = this.source.contentAt(paneIndex);
    if (content?.series !== series) return;
    const crosshairY = this.crosshair?.paneIndex === paneIndex ? this.crosshair.y : null;
    drawAxis(target, content, this.source.tokens(), crosshairY);
  }
}

class PaneLeftAxis implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor(draw: (target: Target) => void) {
    const renderer: IPrimitivePaneRenderer = { draw };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
  }

  attached({ requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.requestUpdate = requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  redraw(): void {
    this.requestUpdate?.();
  }
}

function opaqueHex(context: CanvasRenderingContext2D, color: string): string {
  context.fillStyle = color;
  const parsed = String(context.fillStyle);
  const channels = /^rgba?\((\d+), (\d+), (\d+)/.exec(parsed);
  return channels ? `#${channels.slice(1).map((channel) => Number(channel).toString(16).padStart(2, "0")).join("")}` : parsed;
}

function drawAxis(target: Target, { series, legendBottom }: PaneLeftAxisContent, tokens: ThemeTokens, crosshairY: number | null): void {
  target.useMediaCoordinateSpace(({ context, mediaSize: { height } }) => {
    const { fontSize } = tokens;
    const top = Math.min(legendBottom, height * BAND_TOP_MAX);
    const firstTickY = top + fontSize / 2;
    const lastTickY = height - fontSize / 2;
    const high = series.coordinateToPrice(firstTickY);
    const low = series.coordinateToPrice(lastTickY);
    if (high === null || low === null) return;

    const formatter = series.priceFormatter();
    const labelHeight = fontSize + LABEL_PADDING * 2;
    const textRight = PANE_LEFT_AXIS_WIDTH - TEXT_INSET;
    const label = (text: string, y: number, background: string, color: string) => {
      const centre = Math.max(top + labelHeight / 2, Math.min(height - labelHeight / 2, y));
      context.fillStyle = background;
      context.fillRect(0, centre - labelHeight / 2, PANE_LEFT_AXIS_WIDTH, labelHeight);
      context.fillStyle = color;
      context.fillText(text, textRight, centre);
    };

    context.save();
    context.font = `${fontSize}px ${tokens.fontFamily}`;
    context.textAlign = "right";
    context.textBaseline = "middle";
    context.fillStyle = tokens.chartBg;
    context.fillRect(0, top, PANE_LEFT_AXIS_WIDTH, height - top);
    context.fillStyle = tokens.line;
    context.fillRect(PANE_LEFT_AXIS_WIDTH, top, 1, height - top);

    const ticks = axisTickValues(low, high, (lastTickY - firstTickY) / (fontSize * TICK_SPACING_IN_FONT_SIZES));
    const texts = formatter.formatTickmarks(ticks);
    context.fillStyle = tokens.text2;
    ticks.forEach((value, i) => {
      const y = series.priceToCoordinate(value);
      const text = texts[i];
      if (y !== null && text) context.fillText(text, textRight, y);
    });

    const last = series.lastValueData(false);
    const lastY = last.noData ? null : series.priceToCoordinate(last.price);
    if (!last.noData && lastY !== null) {
      const background = opaqueHex(context, last.color);
      const color = contrastRatioHex(tokens.chartBg, background) >= contrastRatioHex(tokens.text, background) ? tokens.chartBg : tokens.text;
      label(formatter.format(last.price), lastY, background, color);
    }
    const pointed = crosshairY === null || crosshairY < top ? null : series.coordinateToPrice(crosshairY);
    if (crosshairY !== null && pointed !== null) label(formatter.format(pointed), crosshairY, tokens.raised, tokens.text);
    context.restore();
  });
}
