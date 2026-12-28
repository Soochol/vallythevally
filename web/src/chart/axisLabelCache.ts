import { PriceScaleMode, type IChartApi } from "lightweight-charts";

type Pane = ReturnType<IChartApi["panes"]>[number];
interface LabelledSeries {
  priceToCoordinate(price: number): number | null;
}

interface AxisInput {
  percentBaseIndex: number | null;
  min: number | null;
  max: number | null;
  height: number;
  mode: number;
  inverted: boolean;
  font: string;
  fontSize: number;
  minimumWidth: number;
  last: { series: LabelledSeries; price: number; y: number | null }[];
  covered: readonly number[];
}
interface CachedAxis {
  input: AxisInput | null;
  collectedAt: number | null;
  formattedAt: number | null;
  formattedFresh: boolean;
  invalidatedAt: number | null;
  pending: boolean;
  failed: boolean;
  failures: number;
}

const MAX_CONSECUTIVE_FAILURES = 3;

function sameScaleConfig(a: AxisInput, b: AxisInput): boolean {
  return a.percentBaseIndex === b.percentBaseIndex
    && a.height === b.height && a.mode === b.mode && a.inverted === b.inverted && a.font === b.font && a.fontSize === b.fontSize && a.minimumWidth === b.minimumWidth
    && a.covered.length === b.covered.length && a.covered.every((top, i) => top === b.covered[i])
    && a.last.length === b.last.length && a.last.every((last, i) => {
      const next = b.last[i]!;
      return last.series === next.series && last.price === next.price;
    });
}

function sameInput(a: AxisInput, b: AxisInput): boolean {
  return sameScaleConfig(a, b) && a.min === b.min && a.max === b.max
    && a.last.every((last, i) => last.y === b.last[i]!.y);
}

export class AxisLabelCache {
  private readonly axes = new WeakMap<HTMLElement, CachedAxis>();

  constructor(
    private readonly chart: IChartApi,
    private readonly requestFrame: () => void,
    private readonly labelled: (series: object) => boolean = () => false,
    private readonly taggedPrice: (series: object, lastPrice: number) => number = (_, lastPrice) => lastPrice,
    private readonly coveredTops: (pane: Pane) => readonly number[] = () => [],
  ) {}

  record(pane: Pane): void {
    const key = pane.getHTMLElement();
    if (!key) return;
    const axis = this.axis(key);
    const time = document.timeline.currentTime;
    axis.formattedAt = typeof time === "number" ? time : null;
    axis.formattedFresh = true;
    if (axis.failures > MAX_CONSECUTIVE_FAILURES) return;
    this.requestFrame();
  }

  lastCoordinates(pane: Pane): number[] {
    const key = pane.getHTMLElement();
    const input = key ? this.axes.get(key)?.input : undefined;
    if (!input) return [];
    const coordinates = [...input.covered];
    for (const entry of input.last) {
      const y = entry.series.priceToCoordinate(entry.price);
      if (y !== null) coordinates.push(y);
    }
    return coordinates;
  }

  failed(pane: Pane, error: unknown): void {
    const key = pane.getHTMLElement();
    if (!key) return;
    this.fail(this.axis(key), error);
    this.requestFrame();
  }

  refresh(frame: number, frameTime = frame): boolean {
    let deferred = false;
    for (const pane of this.chart.panes()) {
      const key = pane.getHTMLElement();
      if (!key) continue;
      if (this.refreshAxis(pane, key, frame, frameTime)) deferred = true;
    }
    return deferred;
  }

  private refreshAxis(pane: Pane, key: HTMLElement, frame: number, frameTime: number): boolean {
    let deferred = false;
    const axis = this.axis(key);
    if (axis.collectedAt !== frame) {
      axis.collectedAt = frame;
      const formattedFresh = axis.formattedFresh;
      axis.formattedFresh = false;
      try {
        const input = this.input(pane);
        const alreadyFormatted = axis.input !== null && formattedFresh && axis.formattedAt === frameTime && sameScaleConfig(axis.input, input);
        if (!alreadyFormatted) axis.pending ||= !axis.input || !sameInput(axis.input, input);
        axis.input = input;
        axis.failures = 0;
      } catch (error) {
        this.fail(axis, error);
      }
    }
    if (!axis.input) {
      if (axis.failures > MAX_CONSECUTIVE_FAILURES) {
        axis.pending = false;
        return false;
      }
      deferred = true;
    }
    if (!axis.pending) return deferred;
    if (axis.formattedAt === frameTime || axis.invalidatedAt === frameTime) return true;
    axis.pending = false;
    axis.invalidatedAt = frameTime;
    try {
      pane.priceScale("right").applyOptions({});
      axis.formattedFresh = false;
      if (axis.input) axis.failed = false;
    } catch (error) {
      this.fail(axis, error);
      deferred = axis.failures <= MAX_CONSECUTIVE_FAILURES;
    }
    return deferred;
  }

  private axis(key: HTMLElement): CachedAxis {
    let axis = this.axes.get(key);
    if (!axis) {
      axis = { input: null, collectedAt: null, formattedAt: null, formattedFresh: false, invalidatedAt: null, pending: false, failed: false, failures: 0 };
      this.axes.set(key, axis);
    }
    return axis;
  }

  private fail(axis: CachedAxis, error: unknown): void {
    axis.input = null;
    axis.pending = true;
    axis.failures += 1;
    if (!axis.failed) console.error("Axis label input unavailable; retrying next frame", error);
    axis.failed = true;
  }

  private input(pane: Pane): AxisInput {
    const scale = pane.priceScale("right");
    const range = scale.getVisibleRange();
    const options = scale.options();
    const layout = this.chart.options().layout;
    const usesPercentBase = options.mode === PriceScaleMode.Percentage || options.mode === PriceScaleMode.IndexedTo100;
    const visible = usesPercentBase ? this.chart.timeScale().getVisibleLogicalRange() : null;
    return {
      percentBaseIndex: visible ? Math.floor(visible.from) : null, min: range?.from ?? null, max: range?.to ?? null,
      height: pane.getHeight(), mode: options.mode, inverted: options.invertScale, font: layout.fontFamily, fontSize: layout.fontSize, minimumWidth: options.minimumWidth,
      covered: this.coveredTops(pane),
      last: pane.getSeries().flatMap((series) => {
        const seriesOptions = series.options();
        const seriesScaleId = "priceScaleId" in seriesOptions && typeof seriesOptions.priceScaleId === "string" && seriesOptions.priceScaleId !== "" ? seriesOptions.priceScaleId : "right";
        if (seriesScaleId !== "right") return [];
        if (!seriesOptions.visible || !(seriesOptions.lastValueVisible || this.labelled(series))) return [];
        const last = series.lastValueData(false);
        if (last.noData) return [];
        const price = this.taggedPrice(series, last.price);
        return [{ series, price, y: series.priceToCoordinate(price) }];
      }),
    };
  }
}
