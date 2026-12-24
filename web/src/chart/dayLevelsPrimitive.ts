import type {
  AutoscaleInfo,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import { formatPrice } from "../lib/format";
import {
  EMPTY_RENDERED_DAY_LEVELS,
  type DayLevelDash,
  type RenderedDayLevels,
} from "./dayLevels";
import type { ThemeTokens } from "./theme";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface DayLevelsRenderState {
  readonly rendered: RenderedDayLevels;
  readonly showAxisLabels: boolean;
  readonly fitToScale: boolean;
  readonly isIndex: boolean;
  readonly tokens: Pick<ThemeTokens, "chartBg" | "text" | "fontFamily" | "fontSize">;
}

const DEFAULT_TOKENS: Pick<ThemeTokens, "chartBg" | "text" | "fontFamily" | "fontSize"> = {
  chartBg: "",
  text: "",
  fontFamily: "sans-serif",
  fontSize: 12,
};

const EMPTY_STATE: DayLevelsRenderState = {
  rendered: EMPTY_RENDERED_DAY_LEVELS,
  showAxisLabels: false,
  fitToScale: false,
  isIndex: false,
  tokens: DEFAULT_TOKENS,
};

export function dashPattern(dash: DayLevelDash, hpr: number): number[] {
  if (dash === "dashed") return [6 * hpr, 4 * hpr];
  if (dash === "dotted") return [1.5 * hpr, 3.5 * hpr];
  return [];
}

function traceRoundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

export class DayLevelsPrimitive implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private state: DayLevelsRenderState = EMPTY_STATE;
  private lastLinesDataset: string | null = null;
  private lastLabelsDataset: string | null = null;
  private lastFitDataset = false;

  private readonly mainPaneViews: readonly IPrimitivePaneView[] = [{
    zOrder: () => "normal",
    renderer: (): IPrimitivePaneRenderer => ({
      draw: (target: DrawTarget) => this.drawPane(target),
    }),
  }];

  private readonly axisPaneViews: readonly IPrimitivePaneView[] = [{
    zOrder: () => "normal",
    renderer: (): IPrimitivePaneRenderer => ({
      draw: (target: DrawTarget) => this.drawPriceAxis(target),
    }),
  }];

  constructor(private readonly hostEl?: HTMLElement) {}

  attached({ series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.requestUpdate = null;
  }

  setState(next: DayLevelsRenderState): void {
    this.state = next;
    this.syncDataset();
    this.requestUpdate?.();
  }

  clear(): void {
    this.setState({ ...EMPTY_STATE, tokens: this.state.tokens });
  }

  autoscaleInfo(): AutoscaleInfo | null {
    const { fitToScale, rendered } = this.state;
    if (!fitToScale || rendered.lines.length === 0) return null;
    let minValue = Number.POSITIVE_INFINITY;
    let maxValue = Number.NEGATIVE_INFINITY;
    for (const line of rendered.lines) {
      if (line.price < minValue) minValue = line.price;
      if (line.price > maxValue) maxValue = line.price;
    }
    return { priceRange: { minValue, maxValue } };
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.mainPaneViews;
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.axisPaneViews;
  }

  private syncDataset(): void {
    const el = this.hostEl;
    if (!el) return;
    const { rendered, showAxisLabels, fitToScale } = this.state;
    const nextLines = rendered.lines.length > 0 ? JSON.stringify(rendered.lines) : null;
    if (nextLines !== this.lastLinesDataset) {
      this.lastLinesDataset = nextLines;
      if (nextLines !== null) el.dataset.dayLevels = nextLines;
      else delete el.dataset.dayLevels;
    }
    const nextLabels = showAxisLabels && rendered.labels.length > 0 ? JSON.stringify(rendered.labels) : null;
    if (nextLabels !== this.lastLabelsDataset) {
      this.lastLabelsDataset = nextLabels;
      if (nextLabels !== null) el.dataset.dayLevelLabels = nextLabels;
      else delete el.dataset.dayLevelLabels;
    }
    const nextFit = fitToScale && rendered.lines.length > 0;
    if (nextFit !== this.lastFitDataset) {
      this.lastFitDataset = nextFit;
      if (nextFit) el.dataset.dayLevelFit = "true";
      else delete el.dataset.dayLevelFit;
    }
  }

  private drawPane(target: DrawTarget): void {
    const series = this.series;
    const { rendered, showAxisLabels, tokens } = this.state;
    if (!series || rendered.lines.length === 0) return;
    target.useBitmapCoordinateSpace(({ context, bitmapSize, mediaSize, horizontalPixelRatio, verticalPixelRatio }) => {
      const cssHeight = mediaSize.height;
      for (const line of rendered.lines) {
        const y = series.priceToCoordinate(line.price);
        if (y === null || !Number.isFinite(y) || y < 0 || y > cssHeight) continue;
        const lineWidth = Math.max(1, Math.round(line.width * verticalPixelRatio));
        const yPx = lineWidth % 2 === 1
          ? Math.floor(y * verticalPixelRatio) + 0.5
          : Math.round(y * verticalPixelRatio);
        context.save();
        context.strokeStyle = line.color;
        context.lineWidth = lineWidth;
        context.setLineDash(dashPattern(line.dash, horizontalPixelRatio));
        context.beginPath();
        context.moveTo(0, yPx);
        context.lineTo(bitmapSize.width, yPx);
        context.stroke();
        context.restore();
      }
      if (!showAxisLabels || rendered.labels.length === 0) return;
      context.save();
      context.font = `${Math.round(tokens.fontSize * verticalPixelRatio)}px ${tokens.fontFamily}`;
      context.textAlign = "left";
      context.textBaseline = "alphabetic";
      const xPx = Math.round(6 * horizontalPixelRatio);
      const yOffset = Math.round(4 * verticalPixelRatio);
      for (const label of rendered.labels) {
        const y = series.priceToCoordinate(label.price);
        if (y === null || !Number.isFinite(y) || y < 0 || y > cssHeight) continue;
        const yPx = Math.round(y * verticalPixelRatio);
        context.fillStyle = label.color;
        context.fillText(label.text, xPx, yPx - yOffset);
      }
      context.restore();
    });
  }

  private drawPriceAxis(target: DrawTarget): void {
    const series = this.series;
    const { rendered, showAxisLabels, isIndex, tokens } = this.state;
    if (!series || !showAxisLabels || rendered.labels.length === 0) return;
    target.useBitmapCoordinateSpace(({ context, bitmapSize, mediaSize, horizontalPixelRatio, verticalPixelRatio }) => {
      const cssHeight = mediaSize.height;
      const visible: { readonly label: RenderedDayLevels["labels"][number]; readonly y: number }[] = [];
      for (const label of rendered.labels) {
        const y = series.priceToCoordinate(label.price);
        if (y === null || !Number.isFinite(y) || y < 0 || y > cssHeight) continue;
        visible.push({ label, y });
      }
      if (visible.length === 0) return;
      visible.sort((a, b) => a.y - b.y);
      const pillX = Math.round(2 * horizontalPixelRatio);
      const pillW = Math.max(0, bitmapSize.width - Math.round(4 * horizontalPixelRatio));
      const pillH = Math.round(16 * verticalPixelRatio);
      const rx = Math.round(3 * Math.min(horizontalPixelRatio, verticalPixelRatio));
      const strokeW = Math.max(1, Math.round(horizontalPixelRatio));
      const textRight = bitmapSize.width - Math.round(6 * horizontalPixelRatio);
      context.save();
      context.font = `${Math.round(tokens.fontSize * verticalPixelRatio)}px ${tokens.fontFamily}`;
      context.textAlign = "right";
      context.textBaseline = "middle";
      const pillStep = 17;
      const halfCssH = 8;
      const minCenter = halfCssH;
      const maxCenter = Math.max(minCenter, cssHeight - halfCssH);
      const centers: number[] = [];
      let prevY = Number.NEGATIVE_INFINITY;
      for (const item of visible) {
        const y = Math.max(minCenter, item.y, prevY + pillStep);
        centers.push(y);
        prevY = y;
      }
      if (centers.length > 0 && centers[centers.length - 1]! > maxCenter) {
        centers[centers.length - 1] = maxCenter;
        for (let i = centers.length - 2; i >= 0; i -= 1) {
          centers[i] = Math.max(minCenter, Math.min(centers[i]!, centers[i + 1]! - pillStep));
        }
      }
      for (let i = 0; i < visible.length; i += 1) {
        const item = visible[i]!;
        const top = Math.round(centers[i]! * verticalPixelRatio - pillH / 2);
        traceRoundedRect(context, pillX, top, pillW, pillH, rx);
        context.fillStyle = tokens.chartBg;
        context.fill();
        context.strokeStyle = item.label.color;
        context.lineWidth = strokeW;
        context.stroke();
        context.fillStyle = tokens.text;
        context.fillText(formatPrice(item.label.price, isIndex), textRight, top + pillH / 2);
      }
      context.restore();
    });
  }
}
