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

const panelStyle = { colors: ["ind-1", "ind-2", "ind-3"], width: 1 };
const TECHNICALS = [
  { id: "bollinger", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style: panelStyle },
  { id: "ichimoku", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: panelStyle },
  { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p-macd", visible: true, style: panelStyle },
];

function serve(scenario: Scenario, style: string, firstPage: () => number, technicals: typeof TECHNICALS = []) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const minute = structuredClone(CODE_DEFAULT_PERIOD_SETTINGS.minute);
  const chartSettings = { ...SAVED_CHART_BASE_SETTINGS, ...minute, style, regularHoursOnly: false, indicators: [...minute.indicators, VWAP, ...technicals], panels: [...minute.panels, ...technicals.filter(({ panel }) => panel !== "price").map(({ panel }) => ({ id: panel, stretch: 0.2 }))] };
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
    .poll(() =>
      chart(page).evaluate((element: HTMLElement, to) => {
        window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 0, to });
        return Number(element.dataset.barCount);
      }, TOTAL),
    )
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

declare global {
  interface Window { reservedLegendWidths: string[] }
}

function recordReservedLegendWidths() {
  window.reservedLegendWidths = [];
  new MutationObserver((records) => {
    for (const { addedNodes } of records) for (const node of addedNodes) {
      if (!(node instanceof HTMLElement) || node.dataset.legendProjection === undefined) continue;
      window.reservedLegendWidths = [...node.querySelectorAll<HTMLElement>("[data-price-row] > *, [data-ohlc] > * > span")].map(({ style }) => style.width);
    }
  }).observe(document, { childList: true, subtree: true });
}

const reservedLegendWidths = (page: Page) => page.evaluate(() => window.reservedLegendWidths);

const extremeTags = (page: Page) =>
  chart(page)
    .locator(".chart-extreme b")
    .evaluateAll((prices) => prices.map((price) => ({ price: price.textContent, left: Math.round(price.getBoundingClientRect().left * 10) / 10 })));

test("과거 봉을 이어 받은 차트의 범례 폭은 처음부터 모두 받은 차트와 같다", async ({ page, scenario }) => {
  let firstPage = FIRST_PAGE;
  serve(scenario, "candle", () => firstPage);
  await page.addInitScript(installChartProbe);
  await page.addInitScript(recordReservedLegendWidths);
  const highest = Math.max(...history.map(({ h }) => h)).toLocaleString("ko-KR");
  const lowest = Math.min(...history.map(({ l }) => l)).toLocaleString("ko-KR");
  const wholeHistory = async () => {
    await showAll(page);
    await expect(chart(page).locator(".chart-extreme b")).toHaveText([highest, lowest]);
    await nextChartFrame(page);
    return { legend: await reservedLegendWidths(page), tags: await extremeTags(page) };
  };
  await openChart(page);
  await expect(chart(page).locator(".chart-extreme b")).toHaveText([/^90,/, /^89,/]);
  const narrow = await reservedLegendWidths(page);
  const prepended = await wholeHistory();
  expect(prepended.legend).not.toEqual(narrow);

  firstPage = TOTAL;
  await reloadChart(page);
  expect(await wholeHistory()).toEqual(prepended);
});

async function settledPicture(page: Page): Promise<string> {
  let shown = await picture(page);
  await expect
    .poll(
      async () => {
        const previous = shown;
        shown = await picture(page);
        return shown === previous;
      },
      { intervals: [150] },
    )
    .toBe(true);
  return shown;
}

for (const style of ["candle", "line"]) {
  test(`과거 봉을 이어 받은 ${style} 차트는 지표까지 처음부터 모두 받은 차트와 화면이 같다`, async ({ page, scenario }) => {
    let firstPage = FIRST_PAGE;
    serve(scenario, style, () => firstPage, TECHNICALS);
    const befores: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      const before = url.searchParams.get("before");
      if (url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && before !== null) befores.push(before);
    });
    await page.addInitScript(installChartProbe);
    await openChart(page);
    const box = (await chart(page).boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
    const ranges = [{ from: 0, to: 300 }, { from: 1000, to: 1200 }, { from: TOTAL - 60, to: TOTAL + 5 }];
    const pictures = async () => {
      await page.mouse.move(0, 0);
      const shown: string[] = [];
      for (const range of ranges) {
        await page.evaluate((next) => window.chartProbe.chart.timeScale().setVisibleLogicalRange(next), range);
        shown.push(await settledPicture(page));
      }
      return shown;
    };
    await showAll(page);
    const prepended = await pictures();
    expect(new Set(prepended).size).toBe(ranges.length);
    expect(new Set(befores).size).toBe(befores.length);

    firstPage = TOTAL;
    await reloadChart(page);
    await showAll(page);
    expect(await pictures()).toEqual(prepended);
  });
}

test("여러 시리즈를 묶어 넣은 차트는 하나씩 넣은 차트와 같고 십자선은 한 번만 알린다", async ({ page, scenario }) => {
  serve(scenario, "candle", () => TOTAL, TECHNICALS);
  await page.addInitScript(installChartProbe);
  await openChart(page);
  await showAll(page);
  await settledPicture(page);
  const box = (await chart(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
  await nextChartFrame(page);
  const result = await page.evaluate(async () => {
    const { chart: probed } = window.chartProbe;
    const all = probed.panes().flatMap((pane) => pane.getSeries()).map((series) => ({ series, rows: [...series.data()], isMain: series.seriesType() === "Candlestick" }));
    let moves = 0;
    const count = () => { moves += 1; };
    probed.subscribeCrosshairMove(count);
    const painted = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    const apply = async (batched: boolean) => {
      for (const { series, rows } of all) series.setData(rows.slice(-500));
      await painted();
      probed.timeScale().setVisibleLogicalRange({ from: 100, to: 300 });
      await painted();
      moves = 0;
      const change = () => {
        for (const { series, rows, isMain } of all) {
          if (!isMain) series.setData([]);
          series.setData(rows);
        }
      };
      if (batched) probed.batchData(change);
      else change();
      return {
        moves,
        range: probed.timeScale().getVisibleLogicalRange(),
        lengths: all.map(({ series }) => series.data().length),
        picture: probed.takeScreenshot().toDataURL(),
      };
    };
    const oneByOne = await apply(false);
    const together = await apply(true);
    probed.unsubscribeCrosshairMove(count);
    return { series: all.length, oneByOne, together };
  });
  expect(result.series).toBeGreaterThan(8);
  expect(result.together.lengths).toEqual(result.oneByOne.lengths);
  expect(result.together.range).toEqual(result.oneByOne.range);
  expect(result.together.picture).toBe(result.oneByOne.picture);
  expect(result.oneByOne.moves).toBeGreaterThan(result.series);
  expect(result.together.moves).toBeLessThanOrEqual(2);
});
