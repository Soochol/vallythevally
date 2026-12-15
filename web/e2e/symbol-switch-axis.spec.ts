import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { KINDS } from "../src/chart/indicators/kinds";
import { SAVED_CHART_BASE_SETTINGS, type ChartSettings, type IndicatorConfig } from "../src/chart/settings";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, SEARCH_BUTTON_TITLE, test, withFirstChart, type Scenario } from "./harness";

const LAST_DAY = Date.parse("2026-11-06T00:00:00+09:00") / 1000;
const BAR_COUNT = 500;
const FIRST_SYMBOL = "005930";
const NEXT_SYMBOL = "000660";

interface PaintedFrame {
  bars: number;
  rightWidth: number;
  leftWidth: number;
  lastBarX: number | null;
  indicatorsDrawn: boolean;
}

declare global {
  interface Window { paintedFrames: PaintedFrame[] }
}

function waveBars(price: number): Bar[] {
  return Array.from({ length: BAR_COUNT }, (_, i) => {
    const close = Math.round(price * (1 + 0.1 * Math.sin(i / 15)));
    return { t: LAST_DAY - (BAR_COUNT - 1 - i) * 86_400, o: close, h: Math.round(close * 1.02), l: Math.round(close * 0.98), c: close, v: 1_000_000 + i * 1000 };
  });
}

const macdOn = (axis: "left" | "right"): IndicatorConfig[] => [
  { id: "macd", spec: KINDS.macd.defaults, panel: "p-macd", visible: true, axis, style: { colors: ["ind-1", "ind-2", "ind-3"], width: 1 } },
];

const OSCILLATORS: IndicatorConfig[] = [KINDS.volume.defaults, KINDS.rsi.defaults, KINDS.macd.defaults, KINDS.stochSlow.defaults].map((spec) => (
  { id: spec.kind, spec, panel: `p-${spec.kind}`, visible: true, axis: "right", style: { colors: ["ind-1", "ind-2", "ind-3"], width: 1 } }
));

async function openFirst(page: Page, scenario: Scenario, prices: { first: number; next: number }, indicators: IndicatorConfig[]) {
  await page.addInitScript(installChartProbe);
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const url = new URL(request.url());
    const symbol = url.searchParams.get("symbol")!;
    const bars = url.searchParams.has("before") ? [] : waveBars(symbol === FIRST_SYMBOL ? prices.first : prices.next);
    return { body: { symbol, venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null } };
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings: ChartSettings = { ...SAVED_CHART_BASE_SETTINGS, indicators, panels: indicators.map(({ panel }) => ({ id: panel, stretch: 0.3 })) };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: FIRST_SYMBOL, venue: "combined", period: "D", chartSettings }) });
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(BAR_COUNT));
  await page.evaluate(() => document.fonts.ready);
  await settledAxis(page);
}

async function settledAxis(page: Page) {
  await page.evaluate(async () => {
    let previous = "";
    let equal = 0;
    for (let i = 0; i < 240 && equal < 20; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const chart = window.chartProbe.chart;
      const key = JSON.stringify([chart.priceScale("right").width(), chart.timeScale().width(), chart.panes().map((pane) => pane.getSeries().map((series) => series.data().length))]);
      equal = key === previous ? equal + 1 : 0;
      previous = key;
    }
    if (equal < 20) throw new Error("Axis did not settle");
  });
}

async function recordPaintedFrames(page: Page) {
  await page.evaluate(() => {
    window.paintedFrames = [];
    const chart = window.chartProbe.chart;
    const record = () => {
      const bars = Number(document.querySelector<HTMLElement>("[data-bar-count]")!.dataset.barCount);
      const last = bars > 0 ? window.chartProbe.main.dataByIndex(bars - 1) : null;
      window.paintedFrames.push({
        bars,
        rightWidth: chart.priceScale("right").width(),
        leftWidth: chart.priceScale("left").options().visible ? chart.priceScale("left").width() : 0,
        lastBarX: last ? chart.timeScale().timeToCoordinate(last.time) : null,
        indicatorsDrawn: chart.panes().every((pane) => pane.getSeries().every((series) => series.data().length > 0)),
      });
    };
    chart.panes()[0]!.attachPrimitive({ paneViews: () => [{ renderer: () => ({ draw: record }) }] });
  });
}

async function switchSymbolRecorded(page: Page, scenario: Scenario, nextPrice: number): Promise<PaintedFrame[]> {
  const held = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === NEXT_SYMBOL);
  await recordPaintedFrames(page);
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(NEXT_SYMBOL);
  await expect(dialog.getByRole("option").first()).toContainText(NEXT_SYMBOL);
  await page.keyboard.press("Enter");
  await held.received;
  await settledAxis(page);
  held.reply({ body: { symbol: NEXT_SYMBOL, venue: "combined", period: "D", bars: waveBars(nextPrice), current: null, nextBefore: null, seq: null } });
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(BAR_COUNT));
  await settledAxis(page);
  return page.evaluate(() => window.paintedFrames);
}

const distinct = <T>(values: T[]): T[] => [...new Set(values)];

const AXIS_WIDTH = 80;

for (const axis of ["right", "left"] as const) {
  test(`종목을 바꿔도 지표 패널(${axis} 축)의 축 폭과 봉 자리가 내내 그대로다`, async ({ page, scenario }) => {
    await openFirst(page, scenario, { first: 180_000, next: 180_000 }, macdOn(axis));
    const frames = await switchSymbolRecorded(page, scenario, 180_000);
    expect(frames.some((frame) => frame.bars === 0)).toBe(true);
    expect(distinct(frames.map((frame) => `${frame.leftWidth}/${frame.rightWidth}`))).toEqual([`${axis === "left" ? AXIS_WIDTH : 0}/${AXIS_WIDTH}`]);
    expect(distinct(frames.filter((frame) => frame.bars > 0).map((frame) => frame.lastBarX))).toHaveLength(1);
  });
}

for (const [name, indicators] of [["지표 없이", []], ["지표 패널 넷과 함께", OSCILLATORS]] as const) {
  for (const [first, next] of [[5_000, 1_200_000], [1_200_000, 5_000], [5_000, 12_000_000]] as const) {
    test(`${name} ${first.toLocaleString("en-US")}원 종목에서 ${next.toLocaleString("en-US")}원 종목으로 바꿔도 경계선과 봉이 움직이지 않는다`, async ({ page, scenario }) => {
      await openFirst(page, scenario, { first, next }, [...indicators]);
      const frames = await switchSymbolRecorded(page, scenario, next);
      expect(frames.some((frame) => frame.bars === 0)).toBe(true);
      expect(distinct(frames.map((frame) => frame.rightWidth))).toEqual([AXIS_WIDTH]);
      expect(distinct(frames.filter((frame) => frame.bars > 0).map((frame) => frame.lastBarX))).toHaveLength(1);
      expect(frames.at(-1)!.indicatorsDrawn).toBe(true);
    });
  }
}
