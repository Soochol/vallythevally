import type { IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { OrderSide } from "../api/generated/OrderSide";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { ReplayFill } from "../journal/replayFills";
import { SIDE_LABEL } from "../lib/orderSide";
import { isMinutePeriod } from "../lib/symbol";
import { toChartTime } from "../lib/time";
import { subscribeTheme } from "../persist/theme";
import type { ChartExtension, ChartHost } from "./extensions";
import type { ExtremeBox } from "./extremeTags";
import { readThemeTokens } from "./theme";
import { type OwnTrade, placeTradeMarks } from "./tradeMarks";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface FillMarkSet {
  readonly dayStartUnix: UnixSeconds;
  readonly fills: readonly ReplayFill[];
  readonly note?: string | null;
}

export interface TradeMarkSet {
  readonly trades: readonly OwnTrade[];
  readonly note?: string | null;
}

export type MarkSet = FillMarkSet | TradeMarkSet;

export interface FillMark {
  readonly index: number;
  readonly t: UnixSeconds;
  readonly side: OrderSide;
  readonly quantity: number;
}

const NO_MARKS: readonly FillMark[] = [];
const ARROW_HALF_WIDTH = 4;
const ARROW_HEIGHT = 6;
const ARROW_GAP = 4;
const TEXT_GAP = 2;
const TEXT_MARGIN = 3;
const TEXT_HALO_WIDTH = 3;
const NOTE_INSET = 8;

export function barSeconds(period: Period): number | null {
  return isMinutePeriod(period) ? Number.parseInt(period, 10) * 60 : null;
}

function lastBarAtOrBefore(bars: readonly Bar[], at: UnixSeconds): number {
  let low = 0;
  let high = bars.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (bars[mid]!.t <= at) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

export function placeFillMarks(bars: readonly Bar[], period: Period, set: FillMarkSet | null): readonly FillMark[] {
  const span = barSeconds(period);
  if (span === null || set === null || bars.length === 0 || set.fills.length === 0) return NO_MARKS;
  const sums = new Map<number, FillMark>();
  for (const fill of set.fills) {
    const at = set.dayStartUnix + fill.secondOfDay;
    const index = lastBarAtOrBefore(bars, at);
    if (index < 0) continue;
    const bar = bars[index]!;
    if (at >= bar.t + span) continue;
    const key = index * 2 + (fill.side === "buy" ? 0 : 1);
    const previous = sums.get(key);
    sums.set(key, { index, t: bar.t, side: fill.side, quantity: (previous?.quantity ?? 0) + fill.quantity });
  }
  if (sums.size === 0) return NO_MARKS;
  return [...sums.entries()].sort((a, b) => a[0] - b[0]).map(([, mark]) => mark);
}

const placeMarks = (bars: readonly Bar[], period: Period, set: MarkSet | null): readonly FillMark[] =>
  set !== null && "trades" in set ? placeTradeMarks(bars, period, set.trades) : placeFillMarks(bars, period, set);

export const labelsCollide = (beforeX: number, beforeWidth: number, afterX: number, afterWidth: number): boolean =>
  afterX - beforeX < (beforeWidth + afterWidth) / 2 + TEXT_MARGIN;

export function legibleLabels(items: readonly { readonly x: number; readonly width: number }[]): boolean[] {
  const order = items.map((_, index) => index).sort((a, b) => items[a]!.x - items[b]!.x);
  const legible = items.map(() => true);
  for (let i = 1; i < order.length; i++) {
    const before = items[order[i - 1]!]!;
    const after = items[order[i]!]!;
    if (labelsCollide(before.x, before.width, after.x, after.width)) {
      legible[order[i - 1]!] = false;
      legible[order[i]!] = false;
    }
  }
  return legible;
}

export class FillMarkSource<T extends MarkSet = FillMarkSet> {
  private current: T | null = null;
  private readonly listeners = new Set<() => void>();

  get(): T | null {
    return this.current;
  }

  set(next: T | null): void {
    if (next === this.current) return;
    this.current = next;
    this.listeners.forEach((listener) => listener());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}

interface Placed {
  readonly x: number;
  readonly y: number;
  readonly side: OrderSide;
  readonly text: string;
}

function legibleMarks(placed: readonly Placed[], widths: readonly number[]): boolean[] {
  const legible = placed.map(() => true);
  for (const side of ["buy", "sell"] as const) {
    const members = placed.flatMap((mark, index) => (mark.side === side ? [index] : []));
    const verdict = legibleLabels(members.map((index) => ({ x: placed[index]!.x, width: widths[index]! })));
    members.forEach((index, at) => (legible[index] = verdict[at]!));
  }
  return legible;
}

interface Palette {
  readonly buy: string;
  readonly sell: string;
  readonly halo: string;
  readonly note: string;
  readonly font: string;
  readonly fontSize: number;
}

class MarkPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private placed: readonly Placed[] = [];
  private readonly views = [{
    zOrder: () => "top" as const,
    renderer: (): IPrimitivePaneRenderer => ({ draw: (target) => this.draw(target) }),
  }];

  constructor(private readonly place: () => readonly Placed[], private readonly note: () => string | null, private readonly palette: () => Palette) {}

  attached({ requestUpdate }: { requestUpdate: () => void }): void {
    this.requestUpdate = requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
    this.placed = [];
  }

  updateAllViews(): void {
    this.placed = this.place();
  }

  paneViews() {
    return this.views;
  }

  redraw(): void {
    this.requestUpdate?.();
  }

  private draw(target: DrawTarget): void {
    const placed = this.placed;
    if (placed.length === 0) return;
    const palette = this.palette();
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font = palette.font;
      context.lineJoin = "round";
      context.lineWidth = TEXT_HALO_WIDTH;
      context.strokeStyle = palette.halo;
      const note = this.note();
      if (note !== null) {
        context.textAlign = "left";
        context.textBaseline = "bottom";
        context.fillStyle = palette.note;
        context.strokeText(note, NOTE_INSET, mediaSize.height - NOTE_INSET);
        context.fillText(note, NOTE_INSET, mediaSize.height - NOTE_INSET);
      }
      context.textAlign = "center";
      const widths = placed.map((mark) => context.measureText(mark.text).width);
      const legible = legibleMarks(placed, widths);
      placed.forEach((mark, index) => {
        if (mark.x < 0 || mark.x > mediaSize.width) return;
        const color = mark.side === "buy" ? palette.buy : palette.sell;
        const direction = mark.side === "buy" ? 1 : -1;
        const apex = mark.y + direction * ARROW_GAP;
        const base = apex + direction * ARROW_HEIGHT;
        context.fillStyle = color;
        context.beginPath();
        context.moveTo(mark.x, apex);
        context.lineTo(mark.x - ARROW_HALF_WIDTH, base);
        context.lineTo(mark.x + ARROW_HALF_WIDTH, base);
        context.closePath();
        context.fill();
        if (mark.text === "" || !legible[index]) return;
        context.textBaseline = mark.side === "buy" ? "top" : "bottom";
        const textY = base + direction * TEXT_GAP;
        context.strokeText(mark.text, mark.x, textY);
        context.fillText(mark.text, mark.x, textY);
      });
      context.restore();
    });
  }
}

const NO_PLACED: readonly Placed[] = [];
const drawnFillMarks = new Set<FillMarks>();
let fillMarksConcealed = false;

export function concealFillMarks(concealed: boolean): void {
  fillMarksConcealed = concealed;
  for (const marks of drawnFillMarks) marks.redraw();
}

export class FillMarks implements ChartExtension {
  private readonly primitive: MarkPrimitive;
  private readonly stopSource: () => void;
  private readonly stopTheme: () => void;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private palette: Palette | null = null;
  private measure: CanvasRenderingContext2D | null = null;
  private cache: { bars: readonly Bar[]; length: number; firstT: UnixSeconds | null; lastT: UnixSeconds | null; period: Period; set: MarkSet | null; marks: readonly FillMark[] } | null = null;

  constructor(private readonly host: ChartHost, private readonly source: FillMarkSource<MarkSet>) {
    this.primitive = new MarkPrimitive(() => this.place(), () => this.note(), () => this.paletteNow());
    this.stopSource = source.subscribe(() => this.sync());
    this.stopTheme = subscribeTheme(() => {
      this.palette = null;
      this.primitive.redraw();
    });
    this.attachSeries();
    this.sync();
    drawnFillMarks.add(this);
  }

  redraw(): void {
    this.primitive.redraw();
  }

  reattach(): void {
    this.series = null;
    this.attachSeries();
    this.sync();
  }

  dispose(): void {
    drawnFillMarks.delete(this);
    this.stopSource();
    this.stopTheme();
    this.series?.detachPrimitive(this.primitive);
    this.series = null;
    delete this.host.el.dataset.fillMarks;
  }

  markBoxes(): readonly ExtremeBox[] {
    const placed = this.place();
    if (placed.length === 0) return [];
    const { font, fontSize } = this.paletteNow();
    const measure = (this.measure ??= document.createElement("canvas").getContext("2d"));
    if (measure !== null) measure.font = font;
    const widths = placed.map(({ text }) => measure?.measureText(text).width ?? 0);
    const legible = legibleMarks(placed, widths);
    return placed.flatMap(({ x, y, side, text }, index) => {
      const box = (halfWidth: number, from: number, to: number): ExtremeBox => side === "buy"
        ? { left: x - halfWidth, right: x + halfWidth, top: y + from, bottom: y + to }
        : { left: x - halfWidth, right: x + halfWidth, top: y - to, bottom: y - from };
      const base = ARROW_GAP + ARROW_HEIGHT;
      const arrow = box(ARROW_HALF_WIDTH, ARROW_GAP, base);
      return text === "" || !legible[index] ? [arrow] : [arrow, box(widths[index]! / 2, base + TEXT_GAP, base + TEXT_GAP + fontSize)];
    });
  }

  private attachSeries(): void {
    this.series = this.host.series();
    this.series.attachPrimitive(this.primitive);
  }

  private sync(): void {
    this.marks();
    this.primitive.redraw();
    this.host.marksMoved();
  }

  private marks(): readonly FillMark[] {
    const bars = this.host.bars();
    const period = this.host.view()?.period ?? "D";
    const set = this.source.get();
    const length = bars.length;
    const firstT = length > 0 ? bars[0]!.t : null;
    const lastT = length > 0 ? bars[length - 1]!.t : null;
    const cache = this.cache;
    if (
      cache !== null && cache.bars === bars && cache.length === length && cache.firstT === firstT && cache.lastT === lastT
      && cache.period === period && cache.set === set
    ) return cache.marks;
    const marks = placeMarks(bars, period, set);
    this.cache = { bars, length, firstT, lastT, period, set, marks };
    const dataset = this.host.el.dataset;
    if (marks.length === 0) delete dataset.fillMarks;
    else dataset.fillMarks = JSON.stringify(marks.map(({ t, side, quantity }) => ({ t, side, quantity })));
    return marks;
  }

  private paletteNow(): Palette {
    if (this.palette === null) {
      const tokens = readThemeTokens(this.host.el);
      this.palette = { buy: tokens.up, sell: tokens.down, halo: tokens.chartBg, note: tokens.text2, font: `${tokens.fontSize}px ${tokens.fontFamily}`, fontSize: tokens.fontSize };
    }
    return this.palette;
  }

  private note(): string | null {
    const note = isMinutePeriod(this.host.view()?.period ?? "D") ? (this.source.get()?.note ?? null) : null;
    return note === null ? null : `체결 표시는 ${note}`;
  }

  private place(): readonly Placed[] {
    const series = this.series;
    if (series === null) return [];
    if (fillMarksConcealed) return NO_PLACED;
    const marks = this.marks();
    if (marks.length === 0) return [];
    const set = this.source.get();
    const labelled = set !== null && !("trades" in set);
    const bars = this.host.bars();
    const scale = this.host.chart.timeScale();
    const placed: Placed[] = [];
    for (const mark of marks) {
      const bar = bars[mark.index];
      if (bar === undefined || bar.t !== mark.t) continue;
      const x = scale.timeToCoordinate(toChartTime(bar.t));
      const y = series.priceToCoordinate(mark.side === "buy" ? bar.l : bar.h);
      if (x === null || y === null) continue;
      placed.push({ x, y, side: mark.side, text: labelled ? `${SIDE_LABEL[mark.side]} ${mark.quantity.toLocaleString("ko-KR")}` : "" });
    }
    return placed;
  }
}

export const fillMarksExtension = <T extends MarkSet>(source: FillMarkSource<T>) => (host: ChartHost): ChartExtension => new FillMarks(host, source as unknown as FillMarkSource<MarkSet>);
