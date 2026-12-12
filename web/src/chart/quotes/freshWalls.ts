import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import type { FreshWall } from "../../api/generated/FreshWall";
import type { FreshWallChange } from "../../api/generated/FreshWallChange";
import type { FreshWallPoint } from "../../api/generated/FreshWallPoint";
import type { FreshWallSpan } from "../../api/generated/FreshWallSpan";
import type { MicroSide } from "../../api/generated/MicroSide";
import type { Period } from "../../api/generated/Period";
import { kstYyyymmdd } from "../../api/microEvents";
import { formatVolume } from "../../lib/format";
import type { FreshWallDisplay, FreshWallSpec } from "../indicators/kinds";
import { avgTurnoverPerMinAt, periodMinutes } from "../indicators/quoteTotals";
import type { IndicatorConfig } from "../settings";
import { resolvePartColor, type ThemeTokens } from "../theme";
import { toChartTime } from "../../lib/time";

export const WALL_MATCH_TOLERANCE_MS = 5_000;
export const MIN_WALL_OPACITY = 0.12;
export const FULL_INTENSITY_MINUTES = 30;
export const FRESH_WALL_MAX_CACHED_DATES = 32;

const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

export function kstNextDayStartMs(ms: number): number {
  const dayIndex = Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
  return (dayIndex + 1) * DAY_MS - KST_OFFSET_MS;
}

export interface FreshWallBand {
  readonly side: MicroSide;
  readonly lowWon: number;
  readonly highWon: number;
  readonly bornMs: number;
  readonly addedFromMs: number;
  readonly addedToMs: number;
  readonly qty: number;
  readonly peakQty: number;
  readonly levelMedianQty: number;
  readonly endedMs: number | null;
  readonly points?: readonly FreshWallPoint[];
}

function bandOf(wall: FreshWall, endedMs: number | null, points?: readonly FreshWallPoint[]): FreshWallBand {
  return {
    side: wall.side,
    lowWon: wall.lowWon,
    highWon: wall.highWon,
    bornMs: wall.bornMs,
    addedFromMs: wall.addedFromMs,
    addedToMs: wall.addedToMs,
    qty: wall.qty,
    peakQty: wall.peakQty,
    levelMedianQty: wall.levelMedianQty,
    endedMs,
    points,
  };
}

export function projectBandAtCursor(band: FreshWallBand, cursorMs: number): FreshWallBand | null {
  if (band.bornMs > cursorMs) return null;
  const endedMs = band.endedMs !== null && band.endedMs <= cursorMs ? band.endedMs : null;
  const points = band.points;
  if (points && points.length > 0) {
    let matched = false;
    let qty = 0;
    let peakQty = 0;
    for (const point of points) {
      if (point.recvMs > cursorMs) continue;
      matched = true;
      qty = point.qty;
      if (point.qty > peakQty) peakQty = point.qty;
    }
    if (matched) {
      return { ...band, endedMs, qty, peakQty };
    }
    const firstQty = points[0]!.qty;
    return { ...band, endedMs, qty: firstQty, peakQty: firstQty };
  }
  if (endedMs === null && band.endedMs !== null) {
    return { ...band, endedMs: null, qty: band.qty > 0 ? band.qty : band.peakQty };
  }
  return band;
}

export function projectBandsAtCursor(bands: readonly FreshWallBand[], cursorMs: number | null): readonly FreshWallBand[] {
  if (cursorMs === null) return bands;
  const projected: FreshWallBand[] = [];
  for (const band of bands) {
    const next = projectBandAtCursor(band, cursorMs);
    if (next !== null) projected.push(next);
  }
  return projected;
}

export function sameWall(a: Pick<FreshWallBand, "side" | "lowWon" | "highWon" | "bornMs">, b: Pick<FreshWallBand, "side" | "lowWon" | "highWon" | "bornMs">): boolean {
  return a.side === b.side && a.lowWon === b.lowWon && a.highWon === b.highWon && Math.abs(a.bornMs - b.bornMs) <= WALL_MATCH_TOLERANCE_MS;
}

export class FreshWallBook {
  private readonly byDate = new Map<string, FreshWallBand[]>();
  private sorted: FreshWallBand[] | null = [];

  constructor(private readonly maxDates = FRESH_WALL_MAX_CACHED_DATES) {}

  replaceDay(date: string, spans: readonly FreshWallSpan[], keepDates?: ReadonlySet<string>): string[] {
    const fetched = spans.map((span) => bandOf(span.wall, span.endedMs, span.points));
    const liveOnly = (this.byDate.get(date) ?? []).filter((band) => !fetched.some((other) => sameWall(band, other)));
    this.byDate.delete(date);
    this.byDate.set(date, [...fetched, ...liveOnly]);
    const evicted = this.prune(keepDates);
    this.sorted = null;
    return evicted;
  }

  applyChange(change: FreshWallChange, keepDates?: ReadonlySet<string>): string[] {
    const date = kstYyyymmdd(change.wall.bornMs);
    const list = this.byDate.get(date) ?? [];
    const index = list.findIndex((band) => sameWall(band, change.wall));
    const previous = index >= 0 ? list[index]! : null;
    const endedMs = change.kind === "ended" ? change.recvMs : previous?.endedMs ?? null;
    const prevPoints = previous?.points ?? [];
    const nextPoints: FreshWallPoint[] = [...prevPoints, { recvMs: change.recvMs, qty: change.wall.qty }];
    const next: FreshWallBand = {
      ...bandOf(change.wall, endedMs, nextPoints),
      bornMs: previous?.bornMs ?? change.wall.bornMs,
      peakQty: Math.max(previous?.peakQty ?? 0, change.wall.peakQty),
    };
    if (index >= 0) list[index] = next;
    else list.push(next);
    this.byDate.delete(date);
    this.byDate.set(date, list);
    const evicted = this.prune(keepDates);
    this.sorted = null;
    return evicted;
  }

  touchDates(dates: readonly string[]): void {
    for (const date of dates) {
      const existing = this.byDate.get(date);
      if (existing !== undefined) {
        this.byDate.delete(date);
        this.byDate.set(date, existing);
      }
    }
  }

  deleteDay(date: string): void {
    if (this.byDate.delete(date)) this.sorted = null;
  }

  prune(keepDates?: ReadonlySet<string>): string[] {
    const evicted: string[] = [];
    if (this.byDate.size <= this.maxDates) return evicted;
    for (const date of this.byDate.keys()) {
      if (this.byDate.size <= this.maxDates) break;
      if (keepDates?.has(date)) continue;
      this.byDate.delete(date);
      evicted.push(date);
    }
    if (evicted.length > 0) this.sorted = null;
    return evicted;
  }

  clear(): void {
    this.byDate.clear();
    this.sorted = [];
  }

  bands(): readonly FreshWallBand[] {
    if (this.sorted === null) {
      const all: FreshWallBand[] = [];
      for (const list of this.byDate.values()) all.push(...list);
      all.sort((a, b) => a.bornMs - b.bornMs);
      this.sorted = all;
    }
    return this.sorted;
  }

  liveAt(timeMs: number, endMs: number, cursorMs: number | null = null): FreshWallBand[] {
    const source = projectBandsAtCursor(this.bands(), cursorMs);
    return source.filter((band) => {
      const effectiveEndMs = band.endedMs ?? kstNextDayStartMs(band.bornMs) - 1;
      return band.bornMs < endMs && effectiveEndMs >= timeMs;
    });
  }
}

export function absorbMinutes(band: FreshWallBand, turnoverPerMin: number): number | null {
  if (!(turnoverPerMin > 0)) return null;
  return (band.peakQty * ((band.lowWon + band.highWon) / 2)) / turnoverPerMin;
}

export function wallOpacity(minutes: number | null, maxOpacity: number): number {
  const top = Math.max(MIN_WALL_OPACITY, maxOpacity);
  if (minutes === null) return (MIN_WALL_OPACITY + top) / 2;
  const t = Math.min(1, Math.max(0, Math.log1p(Math.max(0, minutes)) / Math.log1p(FULL_INTENSITY_MINUTES)));
  return MIN_WALL_OPACITY + (top - MIN_WALL_OPACITY) * t;
}

export function barIndexAtOrBefore(bars: readonly { t: number }[], sec: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= sec) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export interface WallSpanIndex {
  readonly start: number;
  readonly end: number;
}

function firstBarEndingAfter(bars: readonly { t: number }[], sec: number, barDurSec: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid]!.t + barDurSec <= sec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function wallBarSpan(bars: readonly { t: number }[], band: FreshWallBand, period: Period = "1m"): WallSpanIndex | null {
  if (bars.length === 0) return null;
  const barDurSec = periodMinutes(period) * 60;
  const bornSec = Math.floor(band.bornMs / 1000);
  const endSec = band.endedMs === null ? Math.floor((kstNextDayStartMs(band.bornMs) - 1) / 1000) : Math.floor(band.endedMs / 1000);
  if (endSec < bars[0]!.t || bornSec >= bars[bars.length - 1]!.t + barDurSec) return null;
  const start = firstBarEndingAfter(bars, bornSec, barDurSec);
  const end = barIndexAtOrBefore(bars, endSec);
  if (start >= bars.length || end < 0 || start > end) return null;
  return { start, end };
}

export function formatWallSummary(band: FreshWallBand, minutes: number | null): string {
  const side = band.side === "ask" ? "매도벽" : "매수벽";
  const price = band.lowWon === band.highWon ? band.lowWon.toLocaleString("ko-KR") : `${band.lowWon.toLocaleString("ko-KR")}~${band.highWon.toLocaleString("ko-KR")}`;
  const absorb = minutes === null ? "" : ` · ${minutes < 10 ? minutes.toFixed(1) : Math.round(minutes)}분치`;
  return `${side} ${price} +${formatVolume(band.peakQty)}${absorb}`;
}

const FRESH_WALL_DRAW_MODE: Record<FreshWallDisplay, { readonly band: boolean; readonly label: boolean }> = {
  number: { band: false, label: true },
  line: { band: true, label: false },
  both: { band: true, label: true },
};

export interface FreshWallLayer {
  readonly spec: FreshWallSpec;
  readonly style: IndicatorConfig["style"];
  readonly bands: readonly FreshWallBand[];
}

export interface FreshWallHost {
  bars(): readonly Bar[];
  tokens(): ThemeTokens;
  period(): Period;
  layers(): readonly FreshWallLayer[];
}

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export class FreshWallOverlay implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private views: IPrimitivePaneView[] = [];

  constructor(private readonly host: FreshWallHost) {}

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
    this.views = layers.map((layer) => {
      const renderer: IPrimitivePaneRenderer = { draw: (target: DrawTarget) => this.drawLayer(target, layer) };
      return { zOrder: () => "normal" as const, renderer: () => renderer };
    });
  }

  private drawLayer(target: DrawTarget, layer: FreshWallLayer): void {
    const chart = this.chart;
    const series = this.series;
    if (!chart || !series || layer.bands.length === 0) return;
    const bars = this.host.bars();
    if (bars.length === 0) return;
    const timeScale = chart.timeScale();
    const range = timeScale.getVisibleLogicalRange();
    if (!range) return;
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(bars.length - 1, Math.ceil(range.to));
    if (from > to) return;
    const tokens = this.host.tokens();
    const period = this.host.period();
    const half = timeScale.options().barSpacing / 2;
    const x = (index: number): number | null => {
      const bar = bars[index];
      return bar ? timeScale.timeToCoordinate(toChartTime(bar.t)) : null;
    };
    target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio, verticalPixelRatio }) => {
      const mode = FRESH_WALL_DRAW_MODE[layer.spec.display];
      const pad = 2 * verticalPixelRatio;
      const fontSize = Math.max(9, Math.round(10 * verticalPixelRatio));
      context.save();
      context.font = `600 ${fontSize}px ${tokens.fontFamily || "sans-serif"}`;
      context.textBaseline = "bottom";
      for (const band of layer.bands) {
        if (band.side === "ask" ? !layer.spec.showAsk : !layer.spec.showBid) continue;
        const span = wallBarSpan(bars, band, period);
        if (!span || span.end < from || span.start > to) continue;
        const left = x(Math.max(span.start, from));
        const right = x(Math.min(span.end, to));
        const top = series.priceToCoordinate(band.highWon);
        const bottom = series.priceToCoordinate(band.lowWon);
        if (left === null || right === null || top === null || bottom === null) continue;
        const x0 = (left - half) * horizontalPixelRatio;
        const x1 = (right + half) * horizontalPixelRatio;
        const y0 = Math.min(top, bottom) * verticalPixelRatio - pad;
        const y1 = Math.max(top, bottom) * verticalPixelRatio + pad;
        const color = resolvePartColor(layer, band.side === "ask" ? "ask" : "bid", tokens);
        context.fillStyle = color;
        if (mode.band) {
          const minutes = absorbMinutes(band, avgTurnoverPerMinAt(bars, span.start, period));
          const alpha = wallOpacity(minutes, layer.spec.maxOpacity);
          context.strokeStyle = color;
          context.globalAlpha = alpha;
          context.fillRect(x0, y0, x1 - x0, y1 - y0);
          context.globalAlpha = Math.min(1, alpha + 0.35);
          context.lineWidth = Math.max(1, horizontalPixelRatio);
          context.strokeRect(x0, y0, x1 - x0, y1 - y0);
          if (band.endedMs !== null) {
            context.beginPath();
            context.moveTo(x1, y0);
            context.lineTo(x1, y1);
            context.lineWidth = Math.max(2, 2 * horizontalPixelRatio);
            context.stroke();
          }
        }
        if (mode.label) {
          context.globalAlpha = 1;
          const label = `+${formatVolume(band.peakQty)}`;
          const labelFits = x1 - x0 >= context.measureText(label).width + 6 * horizontalPixelRatio;
          if (labelFits) {
            context.fillText(label, x0 + 3 * horizontalPixelRatio, y0 - verticalPixelRatio);
          } else if (!mode.band) {
            const yMid = (y0 + y1) / 2;
            const xMid = (x0 + x1) / 2;
            const halfSpan = Math.max((x1 - x0) / 2, 3 * horizontalPixelRatio);
            context.strokeStyle = color;
            context.globalAlpha = 0.85;
            context.lineWidth = Math.max(2, 2 * verticalPixelRatio);
            context.beginPath();
            context.moveTo(xMid - halfSpan, yMid);
            context.lineTo(xMid + halfSpan, yMid);
            context.stroke();
            context.globalAlpha = 1;
            context.beginPath();
            context.arc(xMid, yMid, Math.max(2, 2.5 * horizontalPixelRatio), 0, Math.PI * 2);
            context.fill();
          }
        }
      }
      context.restore();
    });
  }
}
