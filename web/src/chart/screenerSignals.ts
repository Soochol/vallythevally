import type { IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { ScreenerSignal } from "../api/generated/ScreenerSignal";
import { kstDateFromUnix } from "../lib/screener";
import { isIntraday, toChartTime } from "../lib/time";
import type { ChartExtension, ChartHost, ExtensionFactory } from "./extensions";
import { dayInterval } from "./jumpDate";
import { findMatchedBarIndex } from "./matchedDayBand";
import { readThemeTokens, type ThemeTokens } from "./theme";

const ARROW = 5;
const GAP = 4;
const LINE = 14;
const PAD = 3;
const LEVEL_DASH = [4, 4];

export interface PlacedSignals {
  readonly index: number;
  readonly names: readonly string[];
}

function signalBarIndex(bars: readonly Pick<Bar, "t">[], signal: ScreenerSignal, period: Period): number {
  if (!isIntraday(period)) return findMatchedBarIndex(bars, signal.date, period);
  const { start, end } = dayInterval(signal.date);
  const limit = signal.at ?? end - 1;
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && bars[lo - 1]!.t >= start ? lo - 1 : -1;
}

export function placeSignals(signals: readonly ScreenerSignal[], bars: readonly Pick<Bar, "t">[], period: Period): PlacedSignals[] {
  const placed = new Map<number, Set<string>>();
  for (const signal of signals) {
    const index = signalBarIndex(bars, signal, period);
    if (index >= 0) placed.set(index, (placed.get(index) ?? new Set<string>()).add(signal.name));
  }
  return [...placed].sort(([a], [b]) => a - b).map(([index, names]) => ({ index, names: [...names] }));
}

class SignalPrimitive implements ISeriesPrimitive<Time> {
  private attachedTo: SeriesAttachedParameter<Time> | null = null;
  private tokens: { theme: string; value: ThemeTokens } | null = null;

  private readonly views: readonly IPrimitivePaneView[] = [{
    zOrder: () => "top",
    renderer: () => ({
      draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.draw(context, mediaSize.width, mediaSize.height)),
    }),
  }];

  constructor(private readonly host: ChartHost, private readonly signals: readonly ScreenerSignal[], private readonly level: number | null) {}

  attached(parameter: SeriesAttachedParameter<Time>): void {
    this.attachedTo = parameter;
    parameter.requestUpdate();
  }

  detached(): void {
    this.attachedTo = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private theme(): ThemeTokens {
    const theme = document.documentElement.dataset.theme ?? "";
    if (this.tokens?.theme !== theme) this.tokens = { theme, value: readThemeTokens(this.host.el) };
    return this.tokens.value;
  }

  private draw(context: CanvasRenderingContext2D, width: number, height: number): void {
    const attached = this.attachedTo;
    const period = this.host.view()?.period;
    if (!attached || !period) return;
    const bars = this.host.bars();
    const placed = placeSignals(this.signals, bars, period);
    const shown = placed.map(({ index, names }) => `${names.join(",")}@${kstDateFromUnix(bars[index]!.t)}`).join(" ");
    if (this.host.el.dataset.screenerSignals !== shown) this.host.el.dataset.screenerSignals = shown;
    const tokens = this.theme();
    context.save();
    context.font = `600 ${tokens.fontSize}px ${tokens.fontFamily}`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    this.drawLevel(context, attached, tokens, width);
    for (const { index, names } of placed) {
      const bar = bars[index]!;
      const x = attached.chart.timeScale().timeToCoordinate(toChartTime(bar.t));
      const low = attached.series.priceToCoordinate(bar.l);
      const high = attached.series.priceToCoordinate(bar.h);
      if (x === null || low === null || high === null) continue;
      const below = low + GAP + ARROW + LINE <= height;
      const tip = below ? low + GAP : high - GAP;
      const base = below ? tip + ARROW : tip - ARROW;
      context.fillStyle = tokens.accent;
      context.beginPath();
      context.moveTo(x, tip);
      context.lineTo(x - ARROW, base);
      context.lineTo(x + ARROW, base);
      context.fill();
      const label = names.filter((name) => name !== "").join(" · ");
      if (label === "") continue;
      const labelWidth = context.measureText(label).width + PAD * 2;
      const middle = below ? base + LINE / 2 : base - LINE / 2;
      context.fillStyle = tokens.chartBg;
      context.fillRect(x - labelWidth / 2, middle - LINE / 2, labelWidth, LINE);
      context.fillStyle = tokens.text;
      context.fillText(label, x, middle);
    }
    context.restore();
  }

  private drawLevel(context: CanvasRenderingContext2D, { series }: SeriesAttachedParameter<Time>, tokens: ThemeTokens, width: number): void {
    const y = this.level === null ? null : series.priceToCoordinate(this.level);
    if (y === null) return;
    context.save();
    context.strokeStyle = tokens.accent;
    context.lineWidth = 1;
    context.setLineDash(LEVEL_DASH);
    context.beginPath();
    context.moveTo(0, Math.round(y) + 0.5);
    context.lineTo(width, Math.round(y) + 0.5);
    context.stroke();
    context.restore();
  }
}

class ScreenerSignalsExtension implements ChartExtension {
  private readonly primitive: SignalPrimitive;
  private series: ReturnType<ChartHost["series"]>;

  constructor(private readonly host: ChartHost, signals: readonly ScreenerSignal[], level: number | null) {
    this.primitive = new SignalPrimitive(host, signals, level);
    this.series = host.series();
    this.series.attachPrimitive(this.primitive);
  }

  reattach(): void {
    this.series = this.host.series();
    this.series.attachPrimitive(this.primitive);
  }

  dispose(): void {
    this.series.detachPrimitive(this.primitive);
    delete this.host.el.dataset.screenerSignals;
  }
}

export const screenerSignalsExtension = (signals: readonly ScreenerSignal[], level: number | null = null): ExtensionFactory => (host) => new ScreenerSignalsExtension(host, signals, level);
