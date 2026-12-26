import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { Period } from "../src/api/generated/Period";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, dragTowardPast as dragUntil, expect, type Scenario, test } from "./harness";
import { PHONE } from "./phone";

const START = Date.parse("2000-01-03T00:00:00+09:00") / 1000;
const FIRST_PAGE = 500;
const ZOOMED_BARS = 2000;
const LOADING = "과거 봉을 불러오는 중입니다";
const END = "더 이전 봉이 없습니다";
const YEAR_END = "분봉은 최근 1년까지 볼 수 있습니다";
const SCREENS = path.resolve("../target/ux-screens");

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
      period: url.searchParams.get("period") as Period,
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

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

function weekdayMinutes(firstDate: string, lastDate: string): Bar[] {
  const bars: Bar[] = [];
  for (let day = Date.parse(`${firstDate}T00:00:00+09:00`) / 1000; day <= Date.parse(`${lastDate}T00:00:00+09:00`) / 1000; day += 86_400) {
    const weekday = new Date((day + 9 * 3600) * 1000).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (const hour of [10, 11, 12, 13]) bars.push({ t: day + hour * 3600, o: 5000, h: 5060, l: 4950, c: 5000 + bars.length % 50, v: 1000 });
  }
  return bars;
}

function showPeriod(scenario: Scenario, period: Period) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: layout.windows.map((window) => (window.kind === "chart" ? { ...window, period } : window)),
    revision: layout.revision + 1,
  });
}

test.describe("분봉의 끝", () => {
  test.use({ clockStart: "20261109130000" });

  test("약 1년 전 봉에서 끝나면 1년까지라고 알리고 일봉으로 보기를 준다", async ({ page, scenario }) => {
    const all = weekdayMinutes("2025-11-03", "2026-11-06");
    serve(scenario, all);
    showPeriod(scenario, "60m");
    await page.goto("/chart");
    const chart = chartOf(cell(page));
    await dragUntil(page, chart, () => expect(cell(page).getByText(YEAR_END)).toBeVisible({ timeout: 500 }));
    await expect(chart).toHaveAttribute("data-bar-count", String(all.length));
    await expect(page.getByText(END)).toHaveCount(0);
    await expect(cell(page).getByRole("button", { name: "다시 시도" })).toHaveCount(0);
    await shot(page, "minute-year-end-desktop.png");
    await cell(page).getByRole("button", { name: "일봉으로 보기" }).click();
    await expect(cell(page)).toHaveAttribute("aria-label", /일$/);
  });

  test("상장한 지 1년이 안 된 종목은 더 이전 봉이 없다고만 알린다", async ({ page, scenario }) => {
    serve(scenario, weekdayMinutes("2026-06-01", "2026-11-06"));
    showPeriod(scenario, "60m");
    await page.goto("/chart");
    await dragUntil(page, chartOf(cell(page)), () => expect(cell(page).getByText(END)).toBeVisible({ timeout: 500 }));
    await expect(page.getByText(YEAR_END)).toHaveCount(0);
  });

  test("일봉은 약 1년 전에서 끝나도 더 이전 봉이 없다고 알린다", async ({ page, scenario }) => {
    serve(scenario, weekdayMinutes("2025-11-03", "2026-11-06").filter((_, i) => i % 4 === 0));
    showPeriod(scenario, "D");
    await page.goto("/chart");
    await dragUntil(page, chartOf(cell(page)), () => expect(cell(page).getByText(END)).toBeVisible({ timeout: 500 }));
    await expect(page.getByText(YEAR_END)).toHaveCount(0);
  });

  test.describe("휴대폰", () => {
    test.use({ ...PHONE });

    test("휴대폰 분봉도 약 1년 전에서 끝나면 1년까지라고 알린다", async ({ page, scenario }) => {
      serve(scenario, weekdayMinutes("2025-11-03", "2026-11-06"));
      await page.goto("/?screen=stock&code=005930");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await page.getByRole("navigation", { name: "봉 주기" }).locator('[data-period-chip="minute"]').click();
      await expect(cell(page)).toHaveAttribute("aria-label", /분$/);
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await dragUntil(page, chartOf(cell(page)), () => expect(page.getByText(YEAR_END)).toBeVisible({ timeout: 500 }));
      await expect(page.getByRole("button", { name: "일봉으로 보기" })).toBeVisible();
      await expect(cell(page).getByRole("button", { name: "다시 시도" })).toHaveCount(0);
      await shot(page, "minute-year-end-phone.png");
    });
  });
});
