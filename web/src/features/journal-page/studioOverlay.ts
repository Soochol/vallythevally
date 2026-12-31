import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import { toChartTime } from "../../lib/time";
import { type BarFillCluster, buildBarFillClusters, fillRoundedRect, findBarIndexForFill, type OverlayPalette, readOverlayPalette } from "./journalChartOverlay";
import { clamp, formatWon } from "./journalEngine";
import type { JournalBar, JournalFill, JournalTf, JournalTrade } from "./journalTypes";
import { cutIndexAt, momentOf } from "./replay/moments";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface StudioOverlayState {
  readonly trades: readonly JournalTrade[];
  readonly tf: JournalTf;
  readonly bars: readonly JournalBar[];
  readonly at: number | null;
  readonly highlightFill: JournalFill | null;
}

export interface FillPill {
  readonly cluster: BarFillCluster;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface PlacedPill extends FillPill {
  readonly label: string;
  readonly anchorX: number;
  readonly anchorY: number;
}

const PILL_HEIGHT = 20;
const PILL_PADDING = 7;
const PILL_GAP = 14;
const PILL_STEP = 24;
const ARROW_HALF = 5;
const ARROW_HEIGHT = 7;
const EDGE = 4;
const AHEAD_ALPHA = 0.5;
const DIMMED_ALPHA = 0.3;
const MAX_NUDGES = 8;

const overlaps = (a: FillPill, b: FillPill): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export function pillLabel(cluster: BarFillCluster): string {
  const side = cluster.side === "buy" ? "매수" : "매도";
  return `${side} ${formatWon(cluster.vwap, false)}${cluster.count > 1 ? ` · ${cluster.count}건` : ""}`;
}

export function settlePill(pill: FillPill, placed: readonly FillPill[], direction: -1 | 1, height: number): FillPill {
  let settled = pill;
  for (let nudge = 0; nudge < MAX_NUDGES && placed.some((other) => overlaps(settled, other)); nudge += 1) {
    settled = { ...settled, y: settled.y + direction * PILL_STEP };
  }
  return { ...settled, y: clamp(settled.y, EDGE, height - settled.height - EDGE) };
}

export class StudioTradeOverlay implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private requestUpdate: (() => void) | null = null;
  private state: StudioOverlayState | null = null;
  private clusters: readonly BarFillCluster[] = [];
  private pills: readonly FillPill[] = [];
  private palette: OverlayPalette = readOverlayPalette();
  private readonly views: readonly IPrimitivePaneView[] = [
    { zOrder: () => "top", renderer: () => ({ draw: (target) => this.draw(target) }) },
  ];
  private readonly axisViews: readonly ISeriesPrimitiveAxisView[] = [
    {
      coordinate: () => this.averageY() ?? -100,
      text: () => formatWon(this.averagePrice() ?? 0, false),
      textColor: () => this.palette.raised,
      backColor: () => this.palette.text2,
      visible: () => this.averageY() !== null,
      tickVisible: () => false,
    },
  ];

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.chart = chart;
    this.series = series as ISeriesApi<"Candlestick">;
    this.requestUpdate = requestUpdate;
    this.refreshTheme();
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  setState(next: StudioOverlayState): void {
    const held = this.state;
    if (held === null || held.bars !== next.bars || held.trades !== next.trades || held.tf !== next.tf) {
      this.clusters = buildBarFillClusters(next.bars, next.trades, next.tf);
    }
    this.state = next;
    this.requestUpdate?.();
  }

  refreshTheme(): void {
    this.palette = readOverlayPalette();
    this.requestUpdate?.();
  }

  pillAt(x: number, y: number): FillPill | null {
    return this.pills.find((pill) => x >= pill.x && x <= pill.x + pill.width && y >= pill.y && y <= pill.y + pill.height) ?? null;
  }

  private averagePrice(): number | null {
    const trades = this.state?.trades ?? [];
    return trades.length === 1 ? trades[0]!.avgBuy : null;
  }

  private averageY(): number | null {
    const price = this.averagePrice();
    return price === null || this.state?.bars.length === 0 ? null : (this.series?.priceToCoordinate(price) ?? null);
  }

  private draw(target: Target): void {
    const { state, chart, series, palette } = this;
    this.pills = [];
    if (state === null || chart === null || series === null || state.bars.length === 0) return;
    const { bars, trades, tf, at, highlightFill } = state;
    const timeScale = chart.timeScale();
    const xOf = (index: number): number | null => {
      const bar = bars[index];
      return bar === undefined ? null : timeScale.timeToCoordinate(toChartTime(bar.t));
    };

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
      ctx.save();
      ctx.font = `500 12px ${palette.fontFamily}`;
      ctx.textBaseline = "middle";

      for (const trade of trades) this.drawAverage(ctx, trade, xOf, width);
      if (at !== null) {
        const x = xOf(cutIndexAt(bars, at, tf));
        if (x !== null) {
          ctx.strokeStyle = palette.text2;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, 0);
          ctx.lineTo(Math.round(x) + 0.5, height);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      const placed: PlacedPill[] = [];
      for (const cluster of this.clusters) {
        const bar = bars[cluster.barIdx]!;
        const x = xOf(cluster.barIdx);
        const selling = cluster.side === "sell";
        const y = series.priceToCoordinate(selling ? bar.h : bar.l);
        if (x === null || y === null || x < -EDGE || x > width + EDGE) continue;
        const label = pillLabel(cluster);
        const pillWidth = Math.ceil(ctx.measureText(label).width) + PILL_PADDING * 2;
        const wanted: FillPill = {
          cluster,
          x: clamp(x - pillWidth / 2, EDGE, width - pillWidth - EDGE),
          y: selling ? y - PILL_GAP - PILL_HEIGHT : y + PILL_GAP,
          width: pillWidth,
          height: PILL_HEIGHT,
        };
        placed.push({ ...settlePill(wanted, placed, selling ? -1 : 1, height), label, anchorX: x, anchorY: y });
      }
      for (const pill of placed) this.drawPill(ctx, pill, at, highlightFill);
      this.pills = placed;
      ctx.restore();
    });
  }

  private drawAverage(ctx: CanvasRenderingContext2D, trade: JournalTrade, xOf: (index: number) => number | null, width: number): void {
    const { state, series, palette } = this;
    const firstBuy = trade.buys[0];
    const lastSell = trade.sells[trade.sells.length - 1];
    const y = series?.priceToCoordinate(trade.avgBuy) ?? null;
    if (state === null || y === null || firstBuy === undefined) return;
    const from = xOf(findBarIndexForFill(state.bars, firstBuy, state.tf)) ?? 0;
    const to = trade.held !== undefined || lastSell === undefined ? width : (xOf(findBarIndexForFill(state.bars, lastSell, state.tf)) ?? width);
    ctx.strokeStyle = palette.text2;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(from, Math.round(y) + 0.5);
    ctx.lineTo(Math.max(to, from), Math.round(y) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawPill(ctx: CanvasRenderingContext2D, pill: PlacedPill, at: number | null, highlightFill: JournalFill | null): void {
    const { palette } = this;
    const { cluster, label, anchorX, anchorY } = pill;
    const selling = cluster.side === "sell";
    const ahead = at !== null && cluster.fills.every((fill) => momentOf(fill) > at);
    const other = highlightFill !== null && !cluster.fills.some((fill) => fill.orderNo === highlightFill.orderNo && momentOf(fill) === momentOf(highlightFill));
    const direction = selling ? -1 : 1;
    const tip = anchorY + direction * 3;
    ctx.globalAlpha = other ? DIMMED_ALPHA : ahead ? AHEAD_ALPHA : 1;
    ctx.fillStyle = selling ? palette.down : palette.up;
    ctx.beginPath();
    ctx.moveTo(anchorX, tip);
    ctx.lineTo(anchorX - ARROW_HALF, tip + direction * ARROW_HEIGHT);
    ctx.lineTo(anchorX + ARROW_HALF, tip + direction * ARROW_HEIGHT);
    ctx.closePath();
    ctx.fill();
    fillRoundedRect(ctx, pill.x, pill.y, pill.width, pill.height, PILL_HEIGHT / 2);
    ctx.fillStyle = palette.onData;
    ctx.textAlign = "center";
    ctx.fillText(label, pill.x + pill.width / 2, pill.y + pill.height / 2 + 0.5);
    ctx.globalAlpha = 1;
  }
}
