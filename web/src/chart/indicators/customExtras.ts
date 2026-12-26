import { type AutoscaleInfo, type IChartApi, type IPrimitivePaneRenderer, type ISeriesApi, type ISeriesPrimitive, type PriceFormat, PriceScaleMode, type SeriesAttachedParameter, type SeriesType, type Time } from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { toChartTime } from "../../lib/time";
import { legibleLabels } from "../fillMarks";
import type { IndicatorConfig } from "../settings";
import { INDICATOR_DIM_MIX, indicatorColorValue, mixOpaqueHex, SERIES_DIM_MIX, type ThemeTokens } from "../theme";
import { isCustom, plotStyleOf, type CustomDefinition } from "./custom";
import { CUSTOM_AREA_ALPHA, CUSTOM_PRICE_PANE_MARGINS } from "./customDraw";
import { addIchimokuCloud, type IchimokuCloudPoint, type IchimokuCloudSeries } from "./ichimokuCloud";
import type { OutputId, Point } from "./protocol";
import { priceScaleIdFor, type ResolvedAxisSlot } from "./scales";

export interface CustomExtrasChart {
  readonly chart: IChartApi;
  tokens(): ThemeTokens;
  scalePriceOnly?(): boolean;
  guard(draw: () => void): void;
}

export interface CustomExtrasLayer {
  configs(): readonly IndicatorConfig[];
  bars(): readonly Bar[];
  points(configId: string): ReadonlyMap<OutputId, readonly Point[]>;
  main(): ISeriesApi<SeriesType, Time> | null;
  place(config: IndicatorConfig): { pane: number; slot: ResolvedAxisSlot; top: number | undefined; format: PriceFormat; faded: boolean };
}

export interface BarMark {
  readonly t: UnixSeconds;
  readonly price: number;
  readonly above: boolean;
  readonly level: number;
  readonly label: string;
  readonly color: string;
}

interface Drawn {
  readonly config: IndicatorConfig;
  readonly definition: CustomDefinition;
}

interface Fill {
  readonly series: IchimokuCloudSeries;
  readonly frame: string;
  look: string;
  rows: readonly IchimokuCloudPoint[];
}

const ARROW_HALF_WIDTH = 4;
const ARROW_HEIGHT = 6;
const ARROW_GAP = 4;
const TEXT_GAP = 2;
const STACK_GAP = 2;
const TEXT_HALO_WIDTH = 3;
const MARGIN_LIMIT = 0.3;
const NO_DIM = Number.MAX_SAFE_INTEGER;
const PANEL_MARGINS = { top: 0.14, bottom: 0.08 };

const markStep = (fontSize: number) => ARROW_HEIGHT + TEXT_GAP + fontSize + STACK_GAP;

export function buildFillPoints(a: readonly Point[], b: readonly Point[], bars: readonly Bar[], onPrice: boolean): IchimokuCloudPoint[] {
  const rows: IchimokuCloudPoint[] = [];
  let i = 0;
  let j = 0;
  let lastValue: number | undefined;
  for (const bar of bars) {
    while (i < a.length && a[i]!.t < bar.t) i++;
    while (j < b.length && b[j]!.t < bar.t) j++;
    const spanA = a[i]?.t === bar.t ? a[i]!.v : undefined;
    const spanB = b[j]?.t === bar.t ? b[j]!.v : undefined;
    const both = spanA !== undefined && spanB !== undefined;
    if (both) lastValue = spanA;
    const base = onPrice ? bar.c : lastValue;
    if (base === undefined) continue;
    const time = toChartTime(bar.t);
    rows.push(both ? { time, base, spanA, spanB } : { time, base });
  }
  return rows;
}

const sameRows = (a: readonly IchimokuCloudPoint[], b: readonly IchimokuCloudPoint[]) =>
  a.length === b.length && a.every((row, i) => {
    const other = b[i]!;
    return row.time === other.time && row.base === other.base && row.spanA === other.spanA && row.spanB === other.spanB;
  });

function dimAfter(points: readonly Point[]): number | null {
  const first = points.findIndex((point) => point.dim);
  if (first < 0) return NO_DIM;
  return first === 0 ? null : (toChartTime(points[first - 1]!.t) as number);
}

export function placeBarMarks(
  layers: readonly { readonly label: string; readonly above: boolean; readonly color: string; readonly dimColor: string; readonly points: readonly Point[] }[],
  bars: readonly Bar[],
): BarMark[] {
  const byTime = new Map(bars.map((bar) => [bar.t, bar]));
  const depth = new Map<string, number>();
  return layers.flatMap(({ label, above, color, dimColor, points }) =>
    points.flatMap((point) => {
      const bar = point.v === 0 ? undefined : byTime.get(point.t);
      if (!bar) return [];
      const stack = `${above}:${point.t}`;
      const level = depth.get(stack) ?? 0;
      depth.set(stack, level + 1);
      return [{ t: point.t, price: above ? bar.h : bar.l, above, level, label, color: point.dim ? dimColor : color }];
    }));
}

const sameMarks = (a: readonly BarMark[], b: readonly BarMark[]) =>
  a.length === b.length && a.every((mark, i) => {
    const other = b[i]!;
    return mark.t === other.t && mark.price === other.price && mark.above === other.above && mark.level === other.level && mark.label === other.label && mark.color === other.color;
  });

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

class BarMarkPrimitive implements ISeriesPrimitive<Time> {
  marks: readonly BarMark[] = [];
  private attachment: SeriesAttachedParameter<Time> | null = null;
  private placed: readonly (BarMark & { x: number; y: number })[] = [];
  private readonly views = [{
    zOrder: () => "top" as const,
    renderer: (): IPrimitivePaneRenderer => ({ draw: (target) => this.draw(target) }),
  }];

  constructor(private readonly tokens: () => ThemeTokens) {}

  attached(attachment: SeriesAttachedParameter<Time>): void {
    this.attachment = attachment;
  }

  detached(): void {
    this.attachment = null;
    this.placed = [];
  }

  show(marks: readonly BarMark[]): void {
    this.marks = marks;
    this.attachment?.requestUpdate();
  }

  updateAllViews(): void {
    const attachment = this.attachment;
    if (!attachment) return;
    const { chart, series } = attachment;
    this.placed = this.marks.flatMap((mark) => {
      const x = chart.timeScale().timeToCoordinate(toChartTime(mark.t));
      const y = series.priceToCoordinate(mark.price);
      return x === null || y === null ? [] : [{ ...mark, x, y }];
    });
  }

  paneViews() {
    return this.views;
  }

  autoscaleInfo(): AutoscaleInfo | null {
    if (this.marks.length === 0) return null;
    const step = markStep(this.tokens().fontSize);
    const height = this.attachment?.chart.panes()[0]?.getHeight() ?? 0;
    const room = (above: boolean) => {
      const depth = this.marks.reduce((deepest, mark) => (mark.above === above ? Math.max(deepest, mark.level + 1) : deepest), 0);
      return depth === 0 ? 0 : Math.min(ARROW_GAP + depth * step, Math.floor(height * MARGIN_LIMIT));
    };
    return { priceRange: null, margins: { above: room(true), below: room(false) } };
  }

  private draw(target: DrawTarget): void {
    if (this.placed.length === 0) return;
    const tokens = this.tokens();
    const step = markStep(tokens.fontSize);
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font = `${tokens.fontSize}px ${tokens.fontFamily}`;
      context.textAlign = "center";
      context.lineJoin = "round";
      context.lineWidth = TEXT_HALO_WIDTH;
      context.strokeStyle = tokens.chartBg;
      const visible = this.placed.filter((mark) => mark.x >= 0 && mark.x <= mediaSize.width);
      const widths = visible.map((mark) => context.measureText(mark.label).width);
      const rows = new Map<string, number[]>();
      visible.forEach((mark, i) => {
        const key = `${mark.above}:${mark.level}`;
        const row = rows.get(key);
        if (row) row.push(i);
        else rows.set(key, [i]);
      });
      const legible = new Set<number>();
      for (const row of rows.values()) {
        const verdict = legibleLabels(row.map((i) => ({ x: visible[i]!.x, width: widths[i]! })));
        row.forEach((i, at) => verdict[at] && legible.add(i));
      }
      visible.forEach((mark, i) => {
        const direction = mark.above ? -1 : 1;
        const apex = mark.y + direction * (ARROW_GAP + mark.level * step);
        const base = apex + direction * ARROW_HEIGHT;
        context.fillStyle = mark.color;
        context.beginPath();
        context.moveTo(mark.x, apex);
        context.lineTo(mark.x - ARROW_HALF_WIDTH, base);
        context.lineTo(mark.x + ARROW_HALF_WIDTH, base);
        context.closePath();
        context.fill();
        if (!legible.has(i)) return;
        context.textBaseline = mark.above ? "bottom" : "top";
        context.strokeText(mark.label, mark.x, base + direction * TEXT_GAP);
        context.fillText(mark.label, mark.x, base + direction * TEXT_GAP);
      });
      context.restore();
    });
  }
}

export class CustomExtras {
  private readonly fills = new Map<string, Fill>();
  private readonly primitive: BarMarkPrimitive;
  private marked: ISeriesApi<SeriesType, Time> | null = null;

  constructor(private readonly host: CustomExtrasChart, private readonly layer: CustomExtrasLayer) {
    this.primitive = new BarMarkPrimitive(() => host.tokens());
  }

  priceSeries(): IchimokuCloudSeries[] {
    return [...this.fills.values()].filter((fill) => fill.frame.startsWith("0:")).map((fill) => fill.series);
  }

  sync(): void {
    const drawn = this.layer.configs().flatMap((config): Drawn[] =>
      config.visible && isCustom(config.spec) && config.spec.definition ? [{ config, definition: config.spec.definition }] : []);
    this.syncFills(drawn);
    this.syncMarks(drawn);
  }

  clear(): void {
    for (const key of [...this.fills.keys()]) this.removeFill(key);
    this.detachMarks();
  }

  private detachMarks(): void {
    this.marked?.detachPrimitive(this.primitive);
    this.marked = null;
    this.primitive.marks = [];
  }

  private removeFill(key: string): void {
    const fill = this.fills.get(key);
    if (!fill) return;
    this.fills.delete(key);
    this.host.guard(() => this.host.chart.removeSeries(fill.series));
  }

  private toned(faded: boolean, color: string): string {
    return faded ? mixOpaqueHex(color, this.host.tokens().chartBg, INDICATOR_DIM_MIX) : color;
  }

  private syncFills(drawn: readonly Drawn[]): void {
    const unused = new Set(this.fills.keys());
    for (const { config, definition } of drawn) {
      if (definition.fills.length === 0) continue;
      const outputs = this.layer.points(config.id);
      for (const { label, scale } of definition.fills) {
        const style = plotStyleOf(config.style.plots, label);
        const a = outputs.get(`fill:${label}:a`) ?? [];
        const b = outputs.get(`fill:${label}:b`) ?? [];
        const onPrice = config.panel === "price" && scale === "price";
        const rows = style?.view === "hidden" || a.length === 0 || b.length === 0 ? [] : buildFillPoints(a, b, this.layer.bars(), onPrice);
        if (rows.length === 0) continue;
        const key = `${config.id}\u0000${label}`;
        unused.delete(key);
        this.syncFill(key, config, onPrice, style?.color === undefined ? null : indicatorColorValue(this.host.tokens(), style.color), dimAfter(a), rows);
      }
    }
    for (const key of unused) this.removeFill(key);
  }

  private syncFill(key: string, config: IndicatorConfig, onPrice: boolean, chosen: string | null, dimAfterTime: number | null, rows: readonly IchimokuCloudPoint[]): void {
    const tokens = this.host.tokens();
    const { pane, slot, top, format, faded } = this.layer.place(config);
    const scaleId = onPrice ? "right" : pane === 0 ? `custom:${config.id}` : priceScaleIdFor(config, slot);
    const margins = onPrice ? null : pane === 0 ? CUSTOM_PRICE_PANE_MARGINS : { ...PANEL_MARGINS, top: top ?? PANEL_MARGINS.top };
    const excluded = onPrice && (this.host.scalePriceOnly?.() ?? false);
    const main = this.layer.main();
    const priceFormat = onPrice && main ? main.options().priceFormat : format;
    const bull = chosen ?? tokens.up;
    const bear = chosen ?? tokens.down;
    const options = {
      priceLineVisible: false,
      lastValueVisible: false,
      title: "",
      bullColor: this.toned(faded, bull),
      bearColor: this.toned(faded, bear),
      dimBullColor: mixOpaqueHex(bull, tokens.chartBg, SERIES_DIM_MIX),
      dimBearColor: mixOpaqueHex(bear, tokens.chartBg, SERIES_DIM_MIX),
      opacity: CUSTOM_AREA_ALPHA,
      dimAfterTime,
    };
    const frame = `${pane}:${scaleId}:${excluded}`;
    const look = JSON.stringify([options, margins, priceFormat]);
    let fill = this.fills.get(key);
    if (fill && fill.frame !== frame) {
      this.removeFill(key);
      fill = undefined;
    }
    if (!fill) {
      this.host.guard(() => {
        const series = addIchimokuCloud(this.host.chart, { ...options, priceFormat, ...(scaleId === "right" ? {} : { priceScaleId: scaleId }), ...(excluded ? { autoscaleInfoProvider: () => null } : {}) }, pane);
        if (margins) series.priceScale().applyOptions({ mode: PriceScaleMode.Normal, scaleMargins: margins });
        series.setData([...rows]);
        this.fills.set(key, { series, frame, look, rows });
      });
      return;
    }
    const { series } = fill;
    if (fill.look !== look) {
      fill.look = look;
      series.applyOptions({ ...options, priceFormat });
      if (margins) series.priceScale().applyOptions({ scaleMargins: margins });
    }
    if (!sameRows(fill.rows, rows)) {
      fill.rows = rows;
      this.host.guard(() => series.setData([...rows]));
    }
  }

  private syncMarks(drawn: readonly Drawn[]): void {
    const tokens = this.host.tokens();
    const layers = drawn.flatMap(({ config, definition }) => {
      if (definition.marks.length === 0) return [];
      const outputs = this.layer.points(config.id);
      const { faded } = this.layer.place(config);
      return definition.marks.flatMap(({ label, side }) => {
        const style = plotStyleOf(config.style.plots, label);
        if (style?.view === "hidden") return [];
        const color = style?.color === undefined ? tokens.text2 : indicatorColorValue(tokens, style.color);
        return [{ label, above: side === "above", color: this.toned(faded, color), dimColor: mixOpaqueHex(color, tokens.chartBg, SERIES_DIM_MIX), points: outputs.get(`mark:${label}`) ?? [] }];
      });
    });
    const marks = layers.length === 0 ? [] : placeBarMarks(layers, this.layer.bars());
    const main = this.layer.main();
    if (this.marked && (this.marked !== main || marks.length === 0)) this.detachMarks();
    if (!main || marks.length === 0) return;
    if (!this.marked) {
      this.marked = main;
      main.attachPrimitive(this.primitive);
    } else if (sameMarks(this.primitive.marks, marks)) return;
    this.primitive.show(marks);
  }
}
