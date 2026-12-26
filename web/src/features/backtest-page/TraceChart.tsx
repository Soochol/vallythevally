import { CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, LineSeries, LineStyle, type Time } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BacktestTrace } from "../../api/generated/BacktestTrace";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { readThemeTokens } from "../../chart/theme";
import { subscribeTheme } from "../../persist/theme";
import { tradeLabels } from "./tradeLabels";

const WON = { type: "price", precision: 0, minMove: 1 } as const;
const PLOT_TOKENS = ["--series-1", "--series-2", "--series-3", "--series-4", "--series-5", "--series-6"] as const;

export interface TradePoint {
  side: "buy" | "sell";
  date: string;
  price: number;
  label: string | null;
}

const won = (price: number) => Math.round(price).toLocaleString("ko-KR");

export function tradePoints(trace: BacktestTrace, trades: readonly BacktestTrade[], focus: BacktestTrade): TradePoint[] {
  const days = new Set(trace.bars.map((b) => b.date));
  const points = new Map<string, TradePoint>();
  const add = (side: TradePoint["side"], date: string, price: number, chosen: boolean) => {
    if (!days.has(date)) return;
    const key = `${side}|${date}|${price}`;
    if (chosen || !points.has(key)) points.set(key, { side, date, price, label: chosen ? `${side === "buy" ? "산" : "판"} 값 ${won(price)}` : null });
  };
  for (const t of trades) {
    const chosen = t.entryDate === focus.entryDate && t.exitDate === focus.exitDate && t.exitPrice === focus.exitPrice;
    add("buy", t.entryDate, t.entryPrice, chosen);
    if (t.exitDate && t.exitPrice !== null) add("sell", t.exitDate, t.exitPrice, chosen);
  }
  return [...points.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function priceLines(trade: BacktestTrade): Array<{ side: "entry" | "exit"; title: string; price: number }> {
  const lines: Array<{ side: "entry" | "exit"; title: string; price: number }> = [{ side: "entry", title: "진입가", price: trade.entryPrice }];
  if (trade.exitPrice !== null) lines.push({ side: "exit", title: "청산가", price: trade.exitPrice });
  return lines;
}

const AROUND = 25;

export function TraceChart({ trace, trades, focus, holding = false }: { trace: BacktestTrace; trades: readonly BacktestTrade[]; focus: BacktestTrade; holding?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const points = useMemo(() => tradePoints(trace, trades, focus), [trace, trades, focus]);
  const bought = points.find((point) => point.side === "buy" && point.label !== null);
  const sold = points.find((point) => point.side === "sell" && point.label !== null);
  const [themeRevision, setThemeRevision] = useState(0);
  useEffect(() => subscribeTheme(() => setThemeRevision((revision) => revision + 1)), []);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const tokens = readThemeTokens(element);
    const css = getComputedStyle(document.documentElement);
    const chart = createChart(element, {
      autoSize: true,
      layout: { background: { color: tokens.chartBg }, textColor: tokens.text2, fontFamily: tokens.fontFamily, fontSize: tokens.fontSize, attributionLogo: false },
      grid: { vertLines: { color: tokens.grid }, horzLines: { color: tokens.gridH } },
      rightPriceScale: { borderColor: tokens.line },
      timeScale: { borderColor: tokens.line },
    });
    const candles = chart.addSeries(CandlestickSeries, { upColor: tokens.candleUp, downColor: tokens.candleDown, borderUpColor: tokens.candleUp, borderDownColor: tokens.candleDown, wickUpColor: tokens.candleUp, wickDownColor: tokens.candleDown, priceFormat: WON, priceLineVisible: false, lastValueVisible: false });
    candles.setData(trace.bars.map((b) => ({ time: b.date as Time, open: b.open, high: b.high, low: b.low, close: b.close })));
    trace.plots.forEach((plot, index) => {
      const color = css.getPropertyValue(PLOT_TOKENS[index % PLOT_TOKENS.length]!).trim() || tokens.accent;
      const line = chart.addSeries(LineSeries, { color, lineWidth: 2, priceFormat: WON, priceLineVisible: false, lastValueVisible: false, title: plot.label });
      line.setData(trace.bars.flatMap((b, i) => (plot.values[i] === null || plot.values[i] === undefined ? [] : [{ time: b.date as Time, value: plot.values[i]! }])));
    });
    const toneOf = (side: TradePoint["side"]) => (side === "buy" ? tokens.text : (focus.returnPct ?? 0) < 0 ? tokens.down : tokens.up);
    if (focus.exitDate && focus.exitPrice !== null && focus.exitDate > focus.entryDate && bought && sold) {
      const link = chart.addSeries(LineSeries, { color: tokens.text, lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      link.setData([
        { time: bought.date as Time, value: bought.price },
        { time: sold.date as Time, value: sold.price },
      ]);
    }
    createSeriesMarkers(
      candles,
      points.map((point) => ({ time: point.date as Time, position: "atPriceMiddle" as const, price: point.price, shape: "circle" as const, color: toneOf(point.side) })),
    );
    candles.attachPrimitive(
      tradeLabels(
        points.flatMap((point) => (point.label === null ? [] : [{ side: point.side, time: point.date as Time, price: point.price, text: point.label, color: toneOf(point.side) }])),
        { family: tokens.fontFamily, size: tokens.fontSize, halo: tokens.chartBg },
      ),
    );
    for (const line of priceLines(focus)) candles.createPriceLine({ price: line.price, title: line.title, color: line.side === "entry" ? tokens.up : tokens.down, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true });
    const at = trace.bars.findIndex((b) => b.date >= focus.entryDate);
    const exit = focus.exitDate ? trace.bars.findIndex((b) => b.date >= focus.exitDate!) : -1;
    const end = exit < 0 ? trace.bars.length - 1 : exit;
    if (holding && at >= 0) {
      const band = chart.addSeries(HistogramSeries, { color: css.getPropertyValue("--accent-soft").trim() || tokens.grid, priceScaleId: "", priceLineVisible: false, lastValueVisible: false, base: 0 });
      band.priceScale().applyOptions({ scaleMargins: { top: 0, bottom: 0 } });
      band.setData(trace.bars.slice(at, end + 1).map((b) => ({ time: b.date as Time, value: 1 })));
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, at - AROUND), to: Math.min(trace.bars.length - 1, end + AROUND) });
    } else if (at >= 0) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, at - 60), to: Math.min(trace.bars.length - 1, at + 60) });
    return () => chart.remove();
  }, [trace, focus, points, holding, themeRevision]);
  return (
    <div className="bt-trace-chart" ref={host} role="img" aria-label={`${trace.name || trace.code} 타점 차트`} data-bars={trace.bars.length} data-plots={trace.plots.map((p) => p.label).join("|")} data-marks={points.length} data-buy-date={bought?.date} data-buy-price={bought?.price} data-sell-date={sold?.date} data-sell-price={sold?.price} data-lines={priceLines(focus).map((line) => line.title).join("|")}>
      <ul className="bt-trace-legend">
        {trace.plots.map((plot, index) => (
          <li key={plot.label} data-series={index % PLOT_TOKENS.length + 1}>
            {plot.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
