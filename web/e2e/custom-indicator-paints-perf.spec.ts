import type { CDPSession, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { installChartProbe, nextChartFrame } from "./chart-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";

const BAR_COUNT = 5000;
const SAMPLES = 60;
const FRAME_BUDGET_MS = 16;
const LAST_BAR = Date.parse("2026-11-06T15:19:00+09:00") / 1000;

const PLAIN = 'plot(sma(close, 20), "평균")';
const PAINTED = `${PLAIN}
background(close > sma(close, 20), "평균 위")
background(close < sma(close, 60), "긴 평균 아래")
bar_color(volume > sma(volume, 20), "거래 많음")
number(close > open, volume, "거래량")
number(close < open, close - open, "내린 폭", at="below")`;

function minuteHistory(): Bar[] {
  let seed = 20_261_106;
  const random = () => (seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
  let close = 20_000;
  return Array.from({ length: BAR_COUNT }, (_, index) => {
    const open = close;
    close = Math.max(1000, Math.round(open * (1 + (random() - 0.5) * 0.01)));
    return { t: LAST_BAR - (BAR_COUNT - 1 - index) * 60, o: open, h: Math.max(open, close) + Math.round(random() * 40), l: Math.min(open, close) - Math.round(random() * 40), c: close, v: 1_000 + Math.round(random() * 50_000) };
  });
}

function serve(scenario: Scenario, source: string): void {
  const history = minuteHistory();
  const stored: CustomIndicator = { id: "paints", name: "칠", source, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };
  scenario.reply("/api/setup/custom-indicators", { body: [stored] });
  scenario.on("/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    const first = query.get("before") === null;
    return { body: { symbol: query.get("symbol"), venue: "combined", period: query.get("period"), bars: first ? history.slice(0, -1) : [], current: first ? history.at(-1) : null, nextBefore: null, seq: null } };
  });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = { v: 2, style: "candle", scale: "normal", compare: [], panels: [], indicators: [{ id: "c1", spec: { kind: "custom", indicatorId: stored.id, params: {} }, panel: "price", visible: true, style: { colors: [], width: 1, plots: {} } }] };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, placement: {}, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "1m", chartSettings }) });
}

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function mainThreadMs(session: CDPSession): Promise<number> {
  const { metrics } = await session.send("Performance.getMetrics");
  return metrics.find((metric) => metric.name === "TaskDuration")!.value * 1000;
}

async function frameCost(page: Page, session: CDPSession, act: (step: number) => Promise<void>): Promise<number> {
  const taken: number[] = [];
  for (let step = 0; step < SAMPLES; step++) {
    const before = await mainThreadMs(session);
    await act(step);
    await nextChartFrame(page);
    taken.push((await mainThreadMs(session)) - before);
  }
  return Number(median(taken).toFixed(2));
}

const visibleBars = (page: Page) => page.evaluate(() => {
  const range = window.chartProbe.chart.timeScale().getVisibleLogicalRange()!;
  return Math.round(range.to - range.from);
});

for (const [name, source] of [["선만", PLAIN], ["배경색·봉 색·숫자", PAINTED]] as const) {
  test(`@measure ${name} 지표를 5,000봉 차트에서 옮기고 확대할 때 한 화면을 그리는 시간`, async ({ page, scenario }) => {
    serve(scenario, source);
    await page.addInitScript(installChartProbe);
    await page.goto("/chart");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(BAR_COUNT));
    await expect(cell(page).locator('[data-indicator-row="c1"]')).toContainText(/평균 [\d,]+/);
    const box = (await cell(page).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.4];
    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    const results: { bars: number; move: number; zoom: number }[] = [];
    for (const bars of [120, 1000, BAR_COUNT]) {
      await page.evaluate(([shown, all]) => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: all! - shown!, to: all! }), [bars, BAR_COUNT]);
      await nextChartFrame(page);
      const shown = await visibleBars(page);
      await page.mouse.move(x, y);
      await page.mouse.down();
      const move = await frameCost(page, session, (step) => page.mouse.move(x + 60 * Math.sin(step / 5), y));
      await page.mouse.up();
      const zoom = await frameCost(page, session, (step) => page.mouse.wheel(0, step % 2 === 0 ? 60 : -60));
      results.push({ bars: shown, move, zoom });
    }
    console.log(`custom-indicator-paints-perf ${name} ${JSON.stringify(results)}`);
    for (const { move, zoom } of results) expect(Math.max(move, zoom)).toBeLessThanOrEqual(FRAME_BUDGET_MS);
  });
}
