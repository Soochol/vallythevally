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
import { type BarFillCluster, buildBarFillClusters, findBarIndexForFill, type OverlayPalette, readOverlayPalette } from "./journalChartOverlay";
import { formatWon } from "./journalEngine";
import type { JournalBar, JournalFill, JournalTf, JournalTrade } from "./journalTypes";
import { cutIndexAt, momentOf } from "./replay/moments";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface StudioOverlayState {
  readonly trades: readonly JournalTrade[];
  readonly tf: JournalTf;
  readonly bars: readonly JournalBar[];
  readonly at: number | null;
  readonly highlighted: readonly JournalFill[] | null;
  readonly picked: JournalTrade | null;
  readonly pickedFill: JournalFill | null;
  readonly replaying: boolean;
}

export interface FillMark {
  readonly cluster: BarFillCluster;
  readonly x: number;
  readonly y: number;
}

const MARK_GAP = 4;
const MARK_HALF = 6;
const MARK_HEIGHT = 9;
const HIT_HALF = 10;
const EDGE = 4;
const AHEAD_ALPHA = 0.5;
const DIMMED_ALPHA = 0.3;
const AXIS_LABEL_GAP = 20;

const sameFill = (left: JournalFill, right: JournalFill): boolean =>
  left.side === right.side && left.orderNo === right.orderNo && momentOf(left) === momentOf(right);

export function markText({ side, vwap, totalQty, count }: BarFillCluster): string {
  const what = `${side === "buy" ? "매수" : "매도"} ${formatWon(vwap, false)} · ${totalQty.toLocaleString("ko-KR")}주`;
  return count > 1 ? `${what} · ${count}건` : what;
}

export function spreadLabels(buyY: number, sellY: number): readonly [buy: number, sell: number] {
  const short = AXIS_LABEL_GAP - Math.abs(buyY - sellY);
  if (short <= 0) return [buyY, sellY];
  const shift = (sellY <= buyY ? short : -short) / 2;
  return [buyY + shift, sellY - shift];
}

type Side = "buy" | "sell";

export class StudioTradeOverlay implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private requestUpdate: (() => void) | null = null;
  private state: StudioOverlayState | null = null;
  private clusters: readonly BarFillCluster[] = [];
  private marks: readonly FillMark[] = [];
  private palette: OverlayPalette = readOverlayPalette();
  private readonly views: readonly IPrimitivePaneView[] = [
    { zOrder: () => "top", renderer: () => ({ draw: (target) => this.draw(target) }) },
  ];
  private readonly axisViews: readonly ISeriesPrimitiveAxisView[] = [this.axisView("buy"), this.axisView("sell")];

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

  markAt(x: number, y: number): FillMark | null {
    return this.marks.find((mark) => Math.abs(x - mark.x) <= HIT_HALF && Math.abs(y - mark.y) <= HIT_HALF) ?? null;
  }

  private axisView(side: Side): ISeriesPrimitiveAxisView {
    return {
      coordinate: () => this.labelY(side) ?? -100,
      text: () => formatWon(this.averagePrice(side) ?? 0, false),
      textColor: () => this.palette.onData,
      backColor: () => (side === "buy" ? this.palette.up : this.palette.down),
      visible: () => this.labelY(side) !== null,
      tickVisible: () => false,
    };
  }

  private averaged(): JournalTrade | null {
    if (this.state === null) return null;
    const { picked, trades } = this.state;
    return picked ?? (trades.length === 1 ? trades[0]! : null);
  }

  private averagePrice(side: Side): number | null {
    const trade = this.averaged();
    if (trade === null) return null;
    if (side === "buy") return trade.avgBuy;
    return trade.sells.length === 0 ? null : trade.avgSell;
  }

  private averageY(side: Side): number | null {
    const price = this.averagePrice(side);
    return price === null || this.state?.bars.length === 0 ? null : (this.series?.priceToCoordinate(price) ?? null);
  }

  private labelY(side: Side): number | null {
    const buyY = this.averageY("buy");
    const sellY = this.averageY("sell");
    if (buyY === null || sellY === null) return side === "buy" ? buyY : sellY;
    return spreadLabels(buyY, sellY)[side === "buy" ? 0 : 1];
  }

  private draw(target: Target): void {
    const { state, chart, series, palette } = this;
    this.marks = [];
    if (state === null || chart === null || series === null || state.bars.length === 0) return;
    const { bars, tf, at } = state;
    const timeScale = chart.timeScale();
    const xOf = (index: number): number | null => {
      const bar = bars[index];
      return bar === undefined ? null : timeScale.timeToCoordinate(toChartTime(bar.t));
    };

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
      ctx.save();
      const averaged = this.averaged();
      if (averaged !== null) this.drawAverages(ctx, averaged, xOf, width);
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

      const marks: FillMark[] = [];
      for (const cluster of this.clusters) {
        const bar = bars[cluster.barIdx]!;
        const x = xOf(cluster.barIdx);
        const selling = cluster.side === "sell";
        const edge = series.priceToCoordinate(selling ? bar.h : bar.l);
        if (x === null || edge === null || x < -EDGE || x > width + EDGE) continue;
        marks.push({ cluster, x, y: edge + (selling ? -1 : 1) * (MARK_GAP + MARK_HEIGHT / 2) });
      }
      for (const mark of marks) this.drawMark(ctx, mark, state);
      this.marks = marks;
      ctx.restore();
    });
  }

  private drawAverages(ctx: CanvasRenderingContext2D, trade: JournalTrade, xOf: (index: number) => number | null, width: number): void {
    const { state, palette } = this;
    const firstBuy = trade.buys[0];
    if (state === null || firstBuy === undefined) return;
    const from = xOf(findBarIndexForFill(state.bars, firstBuy, state.tf)) ?? 0;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    for (const side of ["buy", "sell"] as const) {
      const y = this.averageY(side);
      if (y === null || from >= width) continue;
      ctx.strokeStyle = side === "buy" ? palette.up : palette.down;
      ctx.beginPath();
      ctx.moveTo(from, Math.round(y) + 0.5);
      ctx.lineTo(width, Math.round(y) + 0.5);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private drawMark(ctx: CanvasRenderingContext2D, { cluster, x, y }: FillMark, { at, highlighted, picked, pickedFill, replaying }: StudioOverlayState): void {
    const { palette } = this;
    const selling = cluster.side === "sell";
    const ahead = at !== null && cluster.fills.every((fill) => momentOf(fill) > at);
    const bright = highlighted ?? (replaying || picked === null ? null : [...picked.buys, ...picked.sells]);
    const dimmed = bright !== null && !cluster.fills.some((fill) => bright.some((other) => sameFill(fill, other)));
    const tip = y + ((selling ? 1 : -1) * MARK_HEIGHT) / 2;
    const base = y - ((selling ? 1 : -1) * MARK_HEIGHT) / 2;
    ctx.globalAlpha = dimmed ? DIMMED_ALPHA : ahead ? AHEAD_ALPHA : 1;
    ctx.fillStyle = selling ? palette.down : palette.up;
    ctx.beginPath();
    ctx.moveTo(x, tip);
    ctx.lineTo(x - MARK_HALF, base);
    ctx.lineTo(x + MARK_HALF, base);
    ctx.closePath();
    ctx.fill();
    if (pickedFill !== null && cluster.fills.some((fill) => sameFill(fill, pickedFill))) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = palette.text;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}
