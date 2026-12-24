import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, expect, type Scenario, test } from "./harness";

const START = Date.parse("2000-01-03T00:00:00+09:00") / 1000;
const FIRST_PAGE = 500;
const ZOOMED_BARS = 2000;
const LOADING = "과거 봉을 불러오는 중입니다";
const END = "더 이전 봉이 없습니다";

const history = (total: number): Bar[] =>
  Array.from({ length: total }, (_, i) => ({ t: START + i * 86_400, o: 5000 + (i % 50), h: 5060, l: 4950, c: 5000 + ((i * 7) % 50), v: 1000 }));

function serve(scenario: Scenario, all: Bar[], gate: Promise<void> = Promise.resolve()) {
  const olderLimits: number[] = [];
  scenario.on((url) => url.pathname === "/api/bars", async (request) => {
    const url = new URL(request.url());
    const limit = Number(url.searchParams.get("limit") ?? FIRST_PAGE);
    const before = url.searchParams.get("before");
    const end = before === null ? all.length : all.findIndex((b) => b.t >= Number(before));
    const start = Math.max(0, end - limit);
    const bars = all.slice(start, end);
    if (before !== null) {
      olderLimits.push(limit);
      await gate;
    }
    const body: BarsPage = {
      symbol: url.searchParams.get("symbol")!,
      venue: null,
      period: "D",
      bars,
      current: null,
      nextBefore: start > 0 ? bars[0]!.t : null,
      seq: null,
    };
    return { body };
  });
  return olderLimits;
}

async function open(page: Page, barCount: number) {
  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(barCount));
  await expect.poll(() => page.evaluate(() => Boolean(window.chartProbe))).toBe(true);
}

const zoomOutTo = (page: Page, visible: number) =>
  page.evaluate((span) => {
    const scale = window.chartProbe.chart.timeScale();
    const range = scale.getVisibleLogicalRange()!;
    scale.setVisibleLogicalRange({ from: range.to - span, to: range.to });
  }, visible);

async function dragTowardPast(page: Page) {
  const box = (await chartOf(cell(page)).boundingBox())!;
  const y = box.y + box.height * 0.6;
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, y, { steps: 8 });
  await page.mouse.up();
}

const leftIndex = (page: Page) => page.evaluate(() => window.chartProbe.chart.timeScale().getVisibleLogicalRange()!.from);

const spareScreens = (page: Page) =>
  page.evaluate(() => {
    const range = window.chartProbe.chart.timeScale().getVisibleLogicalRange()!;
    return range.from / (range.to - range.from);
  });

test("이력이 짧은 차트는 열자마자 끝을 알리지 않는다", async ({ page, scenario }) => {
  serve(scenario, history(40));
  await open(page, 40);
  await expect.poll(() => leftIndex(page)).toBeLessThan(0);
  await expect(page.getByText(END)).toHaveCount(0);
  await dragTowardPast(page);
  await expect(page.getByText(END)).toBeVisible();
});

test("줌아웃하면 비는 만큼 과거 봉을 이어 받아 왼쪽 빈 곳이 남지 않는다", async ({ page, scenario }) => {
  const olderLimits = serve(scenario, history(6000));
  await open(page, FIRST_PAGE);
  await zoomOutTo(page, ZOOMED_BARS);
  await expect.poll(() => olderLimits.length).toBeGreaterThan(0);
  await expect.poll(() => spareScreens(page)).toBeGreaterThanOrEqual(1);
  await expect(page.getByText(LOADING)).toHaveCount(0);
  await expect
    .poll(async () => Number(await chartOf(cell(page)).getAttribute("data-bar-count")) - (FIRST_PAGE + olderLimits.reduce((sum, limit) => sum + limit, 0)), { message: "그린 봉 수는 첫 페이지와 지금까지 받은 과거 봉의 합이다" })
    .toBe(0);
  expect(olderLimits.length).toBeLessThanOrEqual(4);
  expect(olderLimits[0]).toBe(1000);
});

test("과거 봉 응답이 늦으면 불러오는 중을 알리고 도착한 뒤 빈 곳을 채운다", async ({ page, scenario }) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  serve(scenario, history(6000), gate);
  await open(page, FIRST_PAGE);
  await zoomOutTo(page, ZOOMED_BARS);
  await expect(page.getByText(LOADING)).toBeVisible();
  release();
  await expect.poll(() => leftIndex(page)).toBeGreaterThanOrEqual(0);
  await expect(page.getByText(LOADING)).toHaveCount(0);
});

test("더 받을 과거가 없으면 과거 쪽으로 끌어 끝에 닿았을 때 알린다", async ({ page, scenario }) => {
  const olderLimits = serve(scenario, history(800));
  await open(page, FIRST_PAGE);
  await expect(page.getByText(END)).toHaveCount(0);
  await zoomOutTo(page, 1500);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", "800");
  await expect(page.getByText(END)).toHaveCount(0);
  await dragTowardPast(page);
  await expect(page.getByText(END)).toBeVisible();
  expect(olderLimits).toHaveLength(1);
});
