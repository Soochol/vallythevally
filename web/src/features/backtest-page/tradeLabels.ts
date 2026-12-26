import type { IChartApi, IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";

export interface TradeLabel {
  side: "buy" | "sell";
  time: Time;
  price: number;
  text: string;
  color: string;
}

export interface LabelFont {
  family: string;
  size: number;
  halo: string;
}

const GAP = 10;
const HALO_WIDTH = 4;

export function labelPlace(side: TradeLabel["side"], x: number, y: number, textWidth: number, paneWidth: number, size: number): { left: number; middle: number } {
  const before = x - GAP - textWidth;
  const after = x + GAP;
  const [own, other] = side === "buy" ? [before, after] : [after, before];
  if (own >= 0 && own + textWidth <= paneWidth) return { left: own, middle: y };
  return { left: other, middle: side === "buy" ? y + size : y - size };
}

export function tradeLabels(labels: readonly TradeLabel[], font: LabelFont): ISeriesPrimitive<Time> {
  let chart: IChartApi | null = null;
  let series: ISeriesApi<SeriesType, Time> | null = null;
  const renderer: IPrimitivePaneRenderer = {
    draw: (target) =>
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save();
        context.font = `600 ${font.size}px ${font.family}`;
        context.textAlign = "left";
        context.textBaseline = "middle";
        context.lineJoin = "round";
        context.lineWidth = HALO_WIDTH;
        context.strokeStyle = font.halo;
        for (const label of labels) {
          const x = chart?.timeScale().timeToCoordinate(label.time) ?? null;
          const y = series?.priceToCoordinate(label.price) ?? null;
          if (x === null || y === null) continue;
          const { left, middle } = labelPlace(label.side, x, y, context.measureText(label.text).width, mediaSize.width, font.size);
          context.fillStyle = label.color;
          context.strokeText(label.text, left, middle);
          context.fillText(label.text, left, middle);
        }
        context.restore();
      }),
  };
  return {
    attached: (attached: SeriesAttachedParameter<Time>) => {
      chart = attached.chart as IChartApi;
      series = attached.series;
    },
    detached: () => {
      chart = null;
      series = null;
    },
    paneViews: () => [{ renderer: () => renderer, zOrder: () => "top" }],
  };
}
