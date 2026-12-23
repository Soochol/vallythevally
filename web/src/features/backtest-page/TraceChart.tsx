import { CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, LineSeries, LineStyle, type SeriesMarker, type Time } from "lightweight-charts";
import { useEffect, useMemo, useRef } from "react";
import type { BacktestTrace } from "../../api/generated/BacktestTrace";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import { readThemeTokens } from "../../chart/theme";
import { subscribeTheme } from "../../persist/theme";

const WON = { type: "price", precision: 0, minMove: 1 } as const;
const PLOT_TOKENS = ["--series-1", "--series-2", "--series-3", "--series-4", "--series-5", "--series-6"] as const;

export function traceMarkers(trace: BacktestTrace, trades: readonly BacktestTrade[]): SeriesMarker<Time>[] {
  const days = new Set(trace.bars.map((b) => b.date));
  const marks: SeriesMarker<Time>[] = [];
  for (const t of trades) {
    if (days.has(t.entryDate)) marks.push({ time: t.entryDate as Time, position: "belowBar", shape: "arrowUp", color: "", text: "매수" });
    if (t.exitDate && days.has(t.exitDate)) marks.push({ time: t.exitDate as Time, position: "aboveBar", shape: "arrowDown", color: "", text: `매도${t.label ? ` ${t.label}` : ""}` });
  }
  return marks.sort((a, b) => String(a.time).localeCompare(String(b.time)));
}

export function priceLines(trade: BacktestTrade): Array<{ side: "entry" | "exit"; title: string; price: number }> {
  const lines: Array<{ side: "entry" | "exit"; title: string; price: number }> = [{ side: "entry", title: "진입가", price: trade.entryPrice }];
  if (trade.exitPrice !== null) lines.push({ side: "exit", title: "청산가", price: trade.exitPrice });
  return lines;
}

const AROUND = 25;

export function TraceChart({ trace, trades, focus, holding = false }: { trace: BacktestTrace; trades: readonly BacktestTrade[]; focus: BacktestTrade; holding?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const markers = useMemo(() => traceMarkers(trace, trades), [trace, trades]);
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
    createSeriesMarkers(candles, markers.map((m) => ({ ...m, color: m.shape === "arrowUp" ? tokens.up : tokens.down })));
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
    const stop = subscribeTheme(() => {
      const next = readThemeTokens(element);
      chart.applyOptions({ layout: { background: { color: next.chartBg }, textColor: next.text2 } });
    });
    return () => {
      stop();
      chart.remove();
    };
  }, [trace, focus, markers, holding]);
  return (
    <div className="bt-trace-chart" ref={host} role="img" aria-label={`${trace.name || trace.code} 타점 차트`} data-bars={trace.bars.length} data-plots={trace.plots.map((p) => p.label).join("|")} data-marks={markers.length} data-lines={priceLines(focus).map((line) => line.title).join("|")}>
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
