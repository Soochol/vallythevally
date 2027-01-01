import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  type IChartApi,
  type ISeriesApi,
  LineSeries,
  type PriceFormat,
} from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { axisPriceFormat, type AxisGeometry } from "./axisFormat";
import type { ChartStyle } from "./settings";
import { isDimmedAt, mixOpaqueHex, SERIES_DIM_MIX, type ThemeTokens } from "./theme";
import { type LastPriceHost, LastPriceTag } from "./lastPriceTag";
import { toChartTime } from "../lib/time";

export type BarColors = ReadonlyMap<UnixSeconds, string>;

export type MainSeries = (
  | { style: "candle"; api: ISeriesApi<"Candlestick"> }
  | { style: "bar"; api: ISeriesApi<"Bar"> }
  | { style: "line"; api: ISeriesApi<"Line"> }
  | { style: "area"; api: ISeriesApi<"Area"> }
) & { painted?: BarColors; lastTag?: LastPriceTag };

export function priceFormat(isIndex: boolean, geometry?: AxisGeometry): PriceFormat {
  return axisPriceFormat(isIndex ? "index" : "price", isIndex ? 0.01 : 1, geometry);
}

function colors(style: ChartStyle, t: ThemeTokens) {
  switch (style) {
    case "candle":
      return { upColor: t.candleUp, downColor: t.candleDown, borderUpColor: t.candleUp, borderDownColor: t.candleDown, wickUpColor: t.candleUp, wickDownColor: t.candleDown };
    case "bar":
      return { upColor: t.candleUp, downColor: t.candleDown };
    case "line":
      return { color: t.seriesLine };
    case "area":
      return { lineColor: t.seriesLine, topColor: t.seriesFill, bottomColor: "transparent" };
  }
}

export function addMainSeries(chart: IChartApi, style: ChartStyle, t: ThemeTokens, isIndex: boolean, lastPrice: LastPriceHost, geometry?: AxisGeometry): MainSeries {
  const common = { priceFormat: priceFormat(isIndex, geometry), lastValueVisible: false, priceLineVisible: false };
  const main = ((): MainSeries => {
    switch (style) {
      case "candle":
        return { style, api: chart.addSeries(CandlestickSeries, { ...common, ...colors(style, t) }) };
      case "bar":
        return { style, api: chart.addSeries(BarSeries, { ...common, ...colors(style, t), thinBars: false }) };
      case "line":
        return { style, api: chart.addSeries(LineSeries, { ...common, ...colors(style, t), lineWidth: 2 }) };
      case "area":
        return { style, api: chart.addSeries(AreaSeries, { ...common, ...colors(style, t), lineWidth: 2 }) };
    }
  })();
  main.lastTag = new LastPriceTag(lastPrice);
  main.api.attachPrimitive(main.lastTag);
  return main;
}

export function applyMainColors(main: MainSeries, t: ThemeTokens): void {
  main.api.applyOptions(colors(main.style, t));
}

export function repainted(before: BarColors | undefined, after: BarColors): UnixSeconds[] {
  const times: UnixSeconds[] = [];
  for (const [t, color] of after) if (before?.get(t) !== color) times.push(t);
  for (const t of before?.keys() ?? []) if (!after.has(t)) times.push(t);
  return times;
}

function ownColor(b: Bar, tokens: ThemeTokens | undefined, dimAfterT: UnixSeconds | null | undefined, painted: BarColors | undefined): string | undefined {
  const color = painted?.get(b.t);
  if (tokens === undefined || !isDimmedAt(b.t, dimAfterT)) return color;
  if (color !== undefined) return mixOpaqueHex(color, tokens.chartBg, SERIES_DIM_MIX);
  return b.c >= b.o ? tokens.candleUpDim : tokens.candleDownDim;
}

function candleDatum(b: Bar, tokens: ThemeTokens | undefined, dimAfterT: UnixSeconds | null | undefined, painted: BarColors | undefined) {
  const time = toChartTime(b.t);
  const color = ownColor(b, tokens, dimAfterT, painted);
  if (color !== undefined) return { time, open: b.o, high: b.h, low: b.l, close: b.c, color, borderColor: color, wickColor: color };
  return { time, open: b.o, high: b.h, low: b.l, close: b.c };
}

function barDatum(b: Bar, tokens: ThemeTokens | undefined, dimAfterT: UnixSeconds | null | undefined, painted: BarColors | undefined) {
  const time = toChartTime(b.t);
  const color = ownColor(b, tokens, dimAfterT, painted);
  if (color !== undefined) return { time, open: b.o, high: b.h, low: b.l, close: b.c, color };
  return { time, open: b.o, high: b.h, low: b.l, close: b.c };
}

function lineDatum(b: Bar, tokens: ThemeTokens | undefined, dimAfterT: UnixSeconds | null | undefined) {
  const time = toChartTime(b.t);
  if (tokens !== undefined && isDimmedAt(b.t, dimAfterT)) {
    return { time, value: b.c, color: mixOpaqueHex(tokens.seriesLine, tokens.chartBg, SERIES_DIM_MIX) };
  }
  return { time, value: b.c };
}

function areaDatum(b: Bar, tokens: ThemeTokens | undefined, dimAfterT: UnixSeconds | null | undefined) {
  const time = toChartTime(b.t);
  if (tokens !== undefined && isDimmedAt(b.t, dimAfterT)) {
    return { time, value: b.c, lineColor: mixOpaqueHex(tokens.seriesLine, tokens.chartBg, SERIES_DIM_MIX) };
  }
  return { time, value: b.c };
}

export function setMainData(
  main: MainSeries,
  bars: Bar[],
  tokens?: ThemeTokens,
  dimAfterT?: UnixSeconds | null,
): void {
  switch (main.style) {
    case "candle":
      main.api.setData(bars.map((b) => candleDatum(b, tokens, dimAfterT, main.painted)));
      return;
    case "bar":
      main.api.setData(bars.map((b) => barDatum(b, tokens, dimAfterT, main.painted)));
      return;
    case "line":
      main.api.setData(bars.map((b) => lineDatum(b, tokens, dimAfterT)));
      return;
    case "area":
      main.api.setData(bars.map((b) => areaDatum(b, tokens, dimAfterT)));
      return;
  }
}

export function updateMainBar(
  main: MainSeries,
  b: Bar,
  tokens?: ThemeTokens,
  dimAfterT?: UnixSeconds | null,
  historicalUpdate?: boolean,
): void {
  switch (main.style) {
    case "candle":
      main.api.update(candleDatum(b, tokens, dimAfterT, main.painted), historicalUpdate);
      return;
    case "bar":
      main.api.update(barDatum(b, tokens, dimAfterT, main.painted), historicalUpdate);
      return;
    case "line":
      main.api.update(lineDatum(b, tokens, dimAfterT), historicalUpdate);
      return;
    case "area":
      main.api.update(areaDatum(b, tokens, dimAfterT), historicalUpdate);
      return;
  }
}
