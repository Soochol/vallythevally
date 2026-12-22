import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { CODE_DEFAULT_PERIOD_SETTINGS, SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { installChartProbe, nextChartFrame } from "./chart-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, openChart, reloadChart, type Scenario, test, withFirstChart } from "./harness";

const CODE = "005930";
const TOTAL = 1600;
const FIRST_PAGE = 500;
const DAY_OPEN = Date.parse("2026-11-06T09:00:00+09:00") / 1000;
const SESSION_MINUTES = 390;
const VWAP = { id: "vwap", spec: { kind: "anchoredVwap", priceSource: "hlc3", showBands: true, anchorPreset: "open", anchorTime: null }, panel: "price", visible: true, style: { colors: ["ind-5"], width: 1 } };

const history: readonly Bar[] = Array.from({ length: TOTAL }, (_, i) => {
  const back = TOTAL - 1 - i;
  const t = DAY_OPEN - Math.floor(back / SESSION_MINUTES) * 86_400 + (SESSION_MINUTES - 1 - (back % SESSION_MINUTES)) * 60;
  const base = i < 400 ? 1_200_000 : 90_000;
  const o = base + ((i * 37) % 900);
  const c = base + ((i * 53) % 900);
  return { t, o, h: Math.max(o, c) + 60, l: Math.min(o, c) - 60, c, v: 1000 + ((i * 97) % 5000) };
});
const last = history.at(-1)!;

function serve(scenario: Scenario, style: string, firstPage: () => number) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const minute = structuredClone(CODE_DEFAULT_PERIOD_SETTINGS.minute);
  const chartSettings = { ...SAVED_CHART_BASE_SETTINGS, ...minute, style, regularHoursOnly: false, indicators: [...minute.indicators, VWAP] };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { link: "a", symbol: CODE, venue: "krx", period: "1m", chartSettings }) });
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    const before = query.get("before");
    const end = before === null ? TOTAL : history.findIndex((bar) => bar.t >= Number(before));
    const start = Math.max(0, end - (before === null ? firstPage() : Number(query.get("limit") ?? FIRST_PAGE)));
    const bars = history.slice(start, end);
    return { body: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars, current: null, nextBefore: start > 0 ? bars[0]!.t : null, seq: null } };
  });
}

const chart = (page: Page) => chartOf(cell(page));

async function showAll(page: Page) {
  await expect.poll(() => page.evaluate(() => Boolean(window.chartProbe))).toBe(true);
  await expect
    .poll(async () => {
      await page.evaluate((to) => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 0, to }), TOTAL);
      return Number(await chart(page).getAttribute("data-bar-count"));
    })
    .toBe(TOTAL);
}

async function picture(page: Page): Promise<string> {
  await nextChartFrame(page);
  return page.evaluate(() => window.chartProbe.chart.takeScreenshot().toDataURL());
}

for (const style of ["candle", "bar", "line", "area"]) {
  test(`과거 봉을 이어 받은 ${style} 차트는 체결로 갱신한 뒤에도 전체를 다시 그린 것과 화면이 같다`, async ({ page, scenario }) => {
    serve(scenario, style, () => FIRST_PAGE);
    await page.addInitScript(installChartProbe);
    await openChart(page);
    await showAll(page);
    await page.evaluate((to) => window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: to - 60, to: to + 5 }), TOTAL);
    const still = await picture(page);

    const ticks: Bar[] = [
      { ...last, c: last.c + 500, h: last.h + 600, v: last.v + 4000 },
      { t: last.t + 60, o: last.c, h: last.c + 300, l: last.c - 200, c: last.c + 200, v: 2500 },
      { t: last.t + 60, o: last.c, h: last.c + 900, l: last.c - 700, c: last.c - 600, v: 9000 },
      { t: last.t + 120, o: last.c - 600, h: last.c + 100, l: last.c - 800, c: last.c, v: 4200 },
    ];
    for (const tick of ticks) {
      expect(scenario.live.bar(CODE, tick)).toBeGreaterThan(0);
      await expect(chart(page)).toHaveAttribute("data-last-close", String(tick.c));
      await expect(chart(page)).toHaveAttribute("data-last-volume", String(tick.v));
      await nextChartFrame(page);
    }
    await expect.poll(async () => (await picture(page)) === (await picture(page))).toBe(true);
    const updated = await picture(page);
    expect(updated).not.toBe(still);

    await page.evaluate(() => {
      const { chart: probed } = window.chartProbe;
      const range = probed.timeScale().getVisibleLogicalRange()!;
      for (const pane of probed.panes()) for (const series of pane.getSeries()) series.setData([...series.data()]);
      probed.timeScale().setVisibleLogicalRange(range);
    });
    expect(await picture(page)).toBe(updated);
  });
}

test("과거 봉을 이어 받은 차트의 범례 폭은 처음부터 모두 받은 차트와 같다", async ({ page, scenario }) => {
  let firstPage = FIRST_PAGE;
  serve(scenario, "candle", () => firstPage);
  await page.addInitScript(installChartProbe);
  await openChart(page);
  const legendWidths = () =>
    chart(page).evaluate((element) => [...element.querySelectorAll("*")].filter((node) => /^1?\d{1,2},\d{3}$/.test(node.textContent ?? "") && node.children.length === 0).map((node) => Math.round(node.getBoundingClientRect().left * 10) / 10));
  const narrow = await legendWidths();
  await showAll(page);
  await nextChartFrame(page);
  const prepended = await legendWidths();
  expect(prepended.length).toBeGreaterThan(0);

  firstPage = TOTAL;
  await reloadChart(page);
  await showAll(page);
  await nextChartFrame(page);
  expect(await legendWidths()).toEqual(prepended);
  expect(narrow.length).toBeGreaterThan(0);
});
