import { type AutoscaleInfo, type IChartApi, type IPrimitivePaneRenderer, type ISeriesApi, type ISeriesPrimitive, type PriceFormat, PriceScaleMode, type SeriesAttachedParameter, type SeriesType, type Time } from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { toChartTime } from "../../lib/time";
import { formatStoredNumber } from "../../lib/format";
import { labelsCollide } from "../fillMarks";
import type { IndicatorConfig } from "../settings";
import { INDICATOR_DIM_MIX, indicatorColorValue, mixOpaqueHex, SERIES_DIM_MIX, type ThemeTokens, withAlpha } from "../theme";
import { isCustom, paintColor, plotStyleOf, type CustomDefinition } from "./custom";
import { CUSTOM_AREA_ALPHA, CUSTOM_PRICE_PANE_MARGINS } from "./customDraw";
import { BackgroundPrimitive, backgroundSpans, barColorsOf, changeCache, firstFrom, type PaintLayer, type PaintSpan, tailKey } from "./customPaint";
import { addIchimokuCloud, type IchimokuCloudPoint, type IchimokuCloudSeries } from "./ichimokuCloud";
import type { OutputId, Point } from "./protocol";
import type { IndicatorColor } from "./kinds";
import { priceScaleIdFor, type ResolvedAxisSlot } from "./scales";

export interface CustomExtrasChart {
  readonly chart: IChartApi;
  tokens(): ThemeTokens;
  scalePriceOnly?(): boolean;
  paintBars?(colors: ReadonlyMap<UnixSeconds, string>): void;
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
  readonly index: number;
  readonly price: number;
  readonly above: boolean;
  readonly level: number;
  readonly label: string | number;
  readonly color: string;
}

export interface BarMarkLayer {
  readonly label: string | null;
  readonly above: boolean;
  readonly color: string;
  readonly dimColor: string;
  readonly points: readonly Point[];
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
const BACKGROUND_ALPHA = 0.16;
const WIDTH_CACHE_LIMIT = 10_000;
const THINNING_BLOCK_WIDTH = 512;
const NO_BAR_COLORS: ReadonlyMap<UnixSeconds, string> = new Map();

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

export function placeBarMarks(layers: readonly BarMarkLayer[], bars: readonly Bar[]): BarMark[] {
  const byTime = new Map(bars.map((bar, index) => [bar.t, { bar, index }]));
  const depth = new Map<string, number>();
  const marks: BarMark[] = [];
  for (const { label, above, color, dimColor, points } of layers) {
    for (const point of points) {
      const shown = label === null ? point.up === true : point.v !== 0;
      const found = shown ? byTime.get(point.t) : undefined;
      if (!found) continue;
      const { bar, index } = found;
      const stack = `${above}:${point.t}`;
      const level = depth.get(stack) ?? 0;
      depth.set(stack, level + 1);
      marks.push({ t: point.t, index, price: above ? bar.h : bar.l, above, level, label: label ?? point.v, color: point.dim ? dimColor : color });
    }
  }
  return marks;
}

const sameMarks = (a: readonly BarMark[], b: readonly BarMark[]) =>
  a === b || (a.length === b.length && a.every((mark, i) => {
    const other = b[i]!;
    return mark.t === other.t && mark.index === other.index && mark.price === other.price && mark.above === other.above && mark.level === other.level && mark.label === other.label && mark.color === other.color;
  }));

interface Written {
  readonly x: number;
  readonly width: number;
  readonly top: number;
}

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

class BarMarkPrimitive implements ISeriesPrimitive<Time> {
  marks: readonly BarMark[] = [];
  private named: readonly (readonly BarMark[])[] = [];
  private numbered: readonly (readonly BarMark[])[] = [];
  private depth = { above: 0, below: 0 };
  private attachment: SeriesAttachedParameter<Time> | null = null;
  private readonly widths = new Map<string, number>();
  private widthFont = "";
  private readonly texts = new WeakMap<BarMark, string>();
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
  }

  show(marks: readonly BarMark[]): void {
    this.marks = marks;
    const rows = new Map<string, BarMark[]>();
    this.depth = { above: 0, below: 0 };
    for (const mark of marks) {
      const side = mark.above ? "above" : "below";
      this.depth[side] = Math.max(this.depth[side], mark.level + 1);
      const key = `${typeof mark.label}:${side}:${mark.level}`;
      const row = rows.get(key);
      if (row) row.push(mark);
      else rows.set(key, [mark]);
    }
    const sorted = [...rows.values()].map((row) => row.sort((a, b) => a.t - b.t));
    this.named = sorted.filter(([first]) => typeof first!.label === "string");
    this.numbered = sorted.filter(([first]) => typeof first!.label === "number");
    this.attachment?.requestUpdate();
  }

  paneViews() {
    return this.views;
  }

  autoscaleInfo(): AutoscaleInfo | null {
    if (this.marks.length === 0) return null;
    const step = markStep(this.tokens().fontSize);
    const height = this.attachment?.chart.panes()[0]?.getHeight() ?? 0;
    const room = (depth: number) => (depth === 0 ? 0 : Math.min(ARROW_GAP + depth * step, Math.floor(height * MARGIN_LIMIT)));
    return { priceRange: null, margins: { above: room(this.depth.above), below: room(this.depth.below) } };
  }

  private widthOf(context: CanvasRenderingContext2D, text: string): number {
    let width = this.widths.get(text);
    if (width === undefined) {
      if (this.widths.size >= WIDTH_CACHE_LIMIT) this.widths.clear();
      this.widths.set(text, (width = context.measureText(text).width));
    }
    return width;
  }

  private textOf(mark: BarMark): string {
    if (typeof mark.label === "string") return mark.label;
    let text = this.texts.get(mark);
    if (text === undefined) this.texts.set(mark, (text = formatStoredNumber(mark.label)));
    return text;
  }

  private draw(target: DrawTarget): void {
    const attachment = this.attachment;
    if (!attachment || this.marks.length === 0) return;
    const { chart, series } = attachment;
    const scale = chart.timeScale();
    const tokens = this.tokens();
    const step = markStep(tokens.fontSize);
    const font = `${tokens.fontSize}px ${tokens.fontFamily}`;
    if (font !== this.widthFont) {
      this.widthFont = font;
      this.widths.clear();
    }
    const xOf = (mark: BarMark) => scale.timeToCoordinate(toChartTime(mark.t));
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font = font;
      context.textAlign = "center";
      context.lineJoin = "round";
      context.lineWidth = TEXT_HALO_WIDTH;
      context.strokeStyle = tokens.chartBg;
      const collides = (before: BarMark | undefined, after: BarMark | undefined) => {
        const beforeX = before && xOf(before);
        const afterX = after && xOf(after);
        if (!before || !after || beforeX == null || afterX == null) return false;
        return labelsCollide(beforeX, this.widthOf(context, this.textOf(before)), afterX, this.widthOf(context, this.textOf(after)));
      };
      const written: Written[] = [];
      const write = (mark: BarMark, x: number, anchor: number) => {
        const text = this.textOf(mark);
        context.fillStyle = mark.color;
        context.textBaseline = mark.above ? "bottom" : "top";
        context.strokeText(text, x, anchor);
        context.fillText(text, x, anchor);
        written.push({ x, width: this.widthOf(context, text), top: mark.above ? anchor - tokens.fontSize : anchor });
      };
      const blockBars = 2 ** Math.ceil(Math.log2(THINNING_BLOCK_WIDTH / scale.options().barSpacing));
      const blockOf = (mark: BarMark) => Math.floor(mark.index / blockBars);
      const firstOfBlock = (row: readonly BarMark[], block: number) => firstFrom(row.length, (at) => blockOf(row[at]!) >= block);
      const firstBlock = Math.min(...[...this.named, ...this.numbered].map((row) => {
        const shown = row[firstFrom(row.length, (at) => (xOf(row[at]!) ?? Number.POSITIVE_INFINITY) >= 0)];
        return shown ? blockOf(shown) : Number.POSITIVE_INFINITY;
      }));
      for (const row of this.named) {
        for (let i = firstOfBlock(row, firstBlock); i < row.length; i++) {
          const mark = row[i]!;
          const x = xOf(mark);
          if (x === null) continue;
          if (x > mediaSize.width) break;
          const y = series.priceToCoordinate(mark.price);
          if (y === null) continue;
          const direction = mark.above ? -1 : 1;
          const tip = y + direction * (ARROW_GAP + mark.level * step);
          const base = tip + direction * ARROW_HEIGHT;
          context.fillStyle = mark.color;
          context.beginPath();
          context.moveTo(x, tip);
          context.lineTo(x - ARROW_HALF_WIDTH, base);
          context.lineTo(x + ARROW_HALF_WIDTH, base);
          context.closePath();
          context.fill();
          if (!collides(row[i - 1], mark) && !collides(mark, row[i + 1])) write(mark, x, base + direction * TEXT_GAP);
        }
      }
      for (const row of this.numbered) {
        let block = Number.NaN;
        let opener: BarMark | undefined;
        let kept: BarMark | undefined;
        for (let i = firstOfBlock(row, firstBlock); i < row.length; i++) {
          const mark = row[i]!;
          const x = xOf(mark);
          if (x === null) continue;
          if (x > mediaSize.width) break;
          if (blockOf(mark) !== block) {
            block = blockOf(mark);
            opener = row[firstOfBlock(row, block + 1)];
          }
          if (collides(kept, mark) || collides(mark, opener)) continue;
          const y = series.priceToCoordinate(mark.price);
          if (y === null) continue;
          const anchor = y + (mark.above ? -1 : 1) * (ARROW_GAP + mark.level * step);
          const top = mark.above ? anchor - tokens.fontSize : anchor;
          const width = this.widthOf(context, this.textOf(mark));
          if (written.some((other) => Math.abs(other.top - top) < tokens.fontSize && Math.abs(other.x - x) < (other.width + width) / 2)) continue;
          kept = mark;
          write(mark, x, anchor);
        }
      }
      context.restore();
    });
  }
}

export class CustomExtras {
  private readonly fills = new Map<string, Fill>();
  private readonly primitive: BarMarkPrimitive;
  private readonly background = new BackgroundPrimitive();
  private marked: ISeriesApi<SeriesType, Time> | null = null;
  private backed: ISeriesApi<SeriesType, Time> | null = null;
  private readonly placedMarks = changeCache<readonly BarMark[]>();
  private readonly placedSpans = changeCache<readonly (readonly PaintSpan[])[]>();
  private readonly barColors = changeCache<ReadonlyMap<UnixSeconds, string>>();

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
    this.syncBackground(drawn);
    this.syncBarColors(drawn);
    this.syncMarks(drawn);
  }

  clear(): void {
    for (const key of [...this.fills.keys()]) this.removeFill(key);
    this.detachBackground();
    this.detachMarks();
  }

  private detachBackground(): void {
    this.backed?.detachPrimitive(this.background);
    this.backed = null;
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

  private shapeColor(config: IndicatorConfig, label: string, fallback: IndicatorColor | null): string | null {
    const style = plotStyleOf(config.style.plots, label);
    if (style?.view === "hidden") return null;
    const tokens = this.host.tokens();
    const color = style?.color ?? fallback;
    return color === null ? tokens.text2 : indicatorColorValue(tokens, color);
  }

  private paintLayers(drawn: readonly Drawn[], kind: "background" | "bar_color"): { config: IndicatorConfig; color: string; points: readonly Point[] }[] {
    return drawn.flatMap(({ config, definition }) => {
      const paints = definition.paints.filter((paint) => paint.kind === kind);
      if (paints.length === 0) return [];
      const outputs = this.layer.points(config.id);
      return paints.flatMap((paint) => {
        const color = this.shapeColor(config, paint.label, paintColor(definition.paints, paint));
        return color === null ? [] : [{ config, color, points: outputs.get(`${kind}:${paint.label}`) ?? [] }];
      });
    });
  }

  private syncBackground(drawn: readonly Drawn[]): void {
    const tokens = this.host.tokens();
    const layers: PaintLayer[] = this.paintLayers(drawn, "background").map(({ config, color, points }) => ({
      color: withAlpha(this.toned(this.layer.place(config).faded, color), BACKGROUND_ALPHA),
      dimColor: withAlpha(mixOpaqueHex(color, tokens.chartBg, SERIES_DIM_MIX), BACKGROUND_ALPHA),
      points,
    }));
    const main = this.layer.main();
    if (this.backed && (this.backed !== main || layers.length === 0)) this.detachBackground();
    if (!main || layers.length === 0) return;
    const bars = this.layer.bars();
    const spans = this.placedSpans([...tailKey(bars), ...layers.flatMap(({ color, dimColor, points }) => [color, dimColor, ...tailKey(points)])], () =>
      layers.map((layer) => backgroundSpans(layer, bars)));
    if (!this.backed) {
      this.backed = main;
      main.attachPrimitive(this.background);
    }
    this.background.show(spans);
  }

  private syncBarColors(drawn: readonly Drawn[]): void {
    const layers = this.paintLayers(drawn, "bar_color");
    const colors = layers.length === 0 ? NO_BAR_COLORS : this.barColors(layers.flatMap(({ color, points }) => [color, ...tailKey(points)]), () => barColorsOf(layers));
    this.host.paintBars?.(colors);
  }

  private syncMarks(drawn: readonly Drawn[]): void {
    const tokens = this.host.tokens();
    const layers = drawn.flatMap(({ config, definition }) => {
      if (definition.marks.length + definition.numbers.length === 0) return [];
      const outputs = this.layer.points(config.id);
      const { faded } = this.layer.place(config);
      const layerOf = (id: OutputId, name: string, label: string | null, above: boolean): BarMarkLayer[] => {
        const color = this.shapeColor(config, name, null);
        if (color === null) return [];
        return [{ label, above, color: this.toned(faded, color), dimColor: mixOpaqueHex(color, tokens.chartBg, SERIES_DIM_MIX), points: outputs.get(id) ?? [] }];
      };
      return [
        ...definition.marks.flatMap(({ label, side }) => layerOf(`mark:${label}`, label, label, side === "above")),
        ...definition.numbers.flatMap(({ label, side }) => layerOf(`number:${label}`, label, null, side === "above")),
      ];
    });
    const bars = this.layer.bars();
    const marks = layers.length === 0 ? [] : this.placedMarks(
      [...tailKey(bars), ...layers.flatMap(({ label, above, color, dimColor, points }) => [label, above, color, dimColor, ...tailKey(points)])],
      () => placeBarMarks(layers, bars));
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
