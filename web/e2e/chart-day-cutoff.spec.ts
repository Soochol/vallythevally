import { toasts } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { UTCTimestamp } from "lightweight-charts";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import type { IndicatorConfig } from "../src/chart/settings";
import { formatBarTime, fromChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { type Scenario, cell, chartOf, DEFAULT_LAYOUT_ID, expect, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const SYMBOL = "005930";
const COMPARE = "000660";
const SHOW = 50;

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;

function makeBar(date: string, close: number, high = close + 500, low = close - 500): Bar {
  return { t: kst(`${date}T00:00:00`), o: close, h: high, l: low, c: close, v: 100_000 };
}

interface SeedOptions {
  period?: Period;
  compare?: string[];
  indicators?: IndicatorConfig[];
  visibleBars?: number | null;
}

function seed(scenario: Scenario, options: SeedOptions = {}) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const win: LayoutWindow = {
    id: "cell-0",
    link: null,
    kind: "chart",
    symbol: SYMBOL,
    venue: "combined",
    period: options.period ?? "D",
    chartSettings: {
      v: 2,
      style: "candle",
      scale: "normal",
      indicators: options.indicators ?? [],
      compare: options.compare ?? [],
      panels: [],
      visibleBars: options.visibleBars ?? SHOW,
    },
  };
  scenario.documents.saveLayout({
    ...layout,
    windows: [win],
    placement: { v: 1, dock: { root: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" }, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
}

async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function ready(page: Page) {
  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => window.chartProbes?.length ?? 0)).toBeGreaterThanOrEqual(1);
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}

const badge = (page: Page) => page.locator(".dock-group, .window-frame").filter({ has: cell(page, 1) }).locator("[data-jump-chip]");
const jumpCalendar = (page: Page) => page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
const jumpCalls = (scenario: Scenario) => scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === "/api/bars/jump");
const normalDailyCalls = (scenario: Scenario) => scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D");

const dailyBars = (scenario: Scenario): Bar[] => {
  const page = scenario.market.page({ symbol: SYMBOL, period: "D" });
  return page.current ? [...page.bars, page.current] : page.bars;
};

async function openCalendarAndPick(page: Page, date: string) {
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+Shift+KeyG");
  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await cal.locator(`[data-date="${date}"]`).click();
  await expect(cal).toBeHidden();
}

async function rightMarginOf(page: Page): Promise<number> {
  return page.evaluate(() => {
    const probe = window.chartProbes[0]!;
    const count = Number(probe.chart.chartElement().closest("section")?.querySelector("[data-bar-count]")?.getAttribute("data-bar-count"));
    const range = probe.chart.timeScale().getVisibleLogicalRange();
    if (!range) throw new Error("보이는 범위가 없습니다");
    return range.to - (count - 1);
  });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-11-09T10:00:00+09:00"));
  await page.addInitScript(installChartProbe);
});

test("일봉 달력에서 과거 날짜를 고르면 그 날이 마지막 봉이고 오른쪽 여백이 실시간과 같다", async ({ page, scenario }) => {
  seed(scenario);
  await ready(page);

  const initialMargin = await rightMarginOf(page);
  const all = dailyBars(scenario);
  const targetBar = all.at(-6)!;
  const targetDate = formatBarTime(targetBar.t, "D");

  await openCalendarAndPick(page, targetDate);

  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(targetBar.t));
  await expect(badge(page)).toBeVisible();
  await expect(badge(page)).toHaveAttribute("aria-label", new RegExp(targetDate));
  expect(jumpCalls(scenario)).toHaveLength(0);
  await expect.poll(() => rightMarginOf(page)).toBeCloseTo(initialMargin, 1);
});

test("기준일 뒤 폭등 시나리오에서 Y축 최댓값과 MA20 범례 값에 미래가 섞이지 않는다", async ({ page, scenario }) => {
  const preDates = [
    "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-12",
    "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-19",
    "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-26",
    "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-11-02",
    "2026-11-03", "2026-11-04",
  ];
  const preBars = preDates.map((date, idx) => makeBar(date, 70_000 + idx * 100, 70_500 + idx * 100, 69_500 + idx * 100));
  const futureBars = [
    makeBar("2026-11-05", 450_000, 520_000, 400_000),
    makeBar("2026-11-06", 480_000, 540_000, 440_000),
  ];
  const todayBar = makeBar("2026-11-09", 500_000, 560_000, 480_000);
  const expectedMa20 = Math.round(preBars.slice(-20).reduce((sum, b) => sum + b.c, 0) / 20);

  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D", () => ({
    body: {
      symbol: SYMBOL,
      venue: "combined",
      period: "D",
      bars: [...preBars, ...futureBars],
      current: todayBar,
      nextBefore: null,
      seq: null,
    },
  }));

  seed(scenario, {
    indicators: [{ id: "ma20", spec: { kind: "ma", period: 20, method: "sma" }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }],
  });
  await ready(page);

  await openCalendarAndPick(page, "2026-11-04");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(kst("2026-11-04T00:00:00")));
  await frames(page);

  await expect.poll(async () => {
    const row = await cell(page, 1).locator("[data-indicator-row]", { hasText: "이동평균" }).textContent();
    return row ?? "";
  }).toContain(expectedMa20.toLocaleString("ko-KR"));

  const visiblePriceRange = await page.evaluate(() => window.chartProbes[0]!.chart.priceScale("right").getVisibleRange());
  expect(visiblePriceRange).not.toBeNull();
  expect(visiblePriceRange!.to).toBeLessThan(120_000);
});

test("Alt+→를 누르면 한 봉씩 늘고 휴장일은 건너뛰며 오늘에 닿으면 실시간 복귀와 알림을 보인다", async ({ page, scenario }) => {
  const customBars = [
    makeBar("2026-11-02", 68_000),
    makeBar("2026-11-03", 69_000),
    makeBar("2026-11-04", 70_000),
    makeBar("2026-11-06", 72_000),
  ];
  const todayBar = makeBar("2026-11-09", 74_000);
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D", () => ({
    body: {
      symbol: SYMBOL,
      venue: "combined",
      period: "D",
      bars: customBars,
      current: todayBar,
      nextBefore: null,
      seq: null,
    },
  }));

  seed(scenario);
  await ready(page);
  await openCalendarAndPick(page, "2026-11-04");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "3");

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "4");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(kst("2026-11-06T00:00:00")));

  await page.keyboard.press("Alt+ArrowRight");
  await expect(badge(page)).toBeHidden();
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "5");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(kst("2026-11-09T00:00:00")));
  await expect(toasts(page)).toContainText("오늘이라 실시간으로 돌아왔습니다");
});

test("첫 봉에서 전 거래일 버튼을 누르면 과거 페이지를 받는 동안 칩이 receiving 상태를 지난다", async ({ page, scenario }) => {
  const firstT = kst("2026-11-05T00:00:00");
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D" && !url.searchParams.has("before"), () => ({
    body: {
      symbol: SYMBOL,
      venue: "combined",
      period: "D",
      bars: [makeBar("2026-11-05", 70_000), makeBar("2026-11-06", 71_000)],
      current: makeBar("2026-11-09", 72_000),
      nextBefore: firstT,
      seq: null,
    },
  }));

  seed(scenario);
  const heldOlder = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D" && url.searchParams.has("before"));
  await ready(page);

  await openCalendarAndPick(page, "2026-11-05");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "1");

  await badge(page).locator("[data-jump-prev]").click();
  await heldOlder.received;
  await expect(badge(page)).toHaveAttribute("data-receiving", "");

  heldOlder.reply({
    body: {
      symbol: SYMBOL,
      venue: "combined",
      period: "D",
      bars: [makeBar("2026-11-03", 68_000), makeBar("2026-11-04", 69_000)],
      current: null,
      nextBefore: null,
      seq: null,
    },
  });

  await expect(badge(page)).not.toHaveAttribute("data-receiving", "");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "2");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(kst("2026-11-04T00:00:00")));
});

test("시점 차단 중 실시간 프레임이 와도 봉이 늘지 않고 실시간 복귀 시 재조회 없이 붙는다", async ({ page, scenario }) => {
  seed(scenario);
  await ready(page);
  const latest = scenario.market.page({ symbol: SYMBOL, period: "D" }).current!;

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page)).toBeVisible();

  const cutCount = await chartOf(cell(page, 1)).getAttribute("data-bar-count");
  const cutLastT = await chartOf(cell(page, 1)).getAttribute("data-last-bar-t");
  const callsBefore = normalDailyCalls(scenario).length;

  const liveBar: Bar = { ...latest, t: latest.t + 86_400, c: latest.c + 1_000, h: latest.h + 1_000 };
  expect(scenario.live.bar(SYMBOL, liveBar, "confirmed")).toBeGreaterThan(0);
  await frames(page);

  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", cutCount!);
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", cutLastT!);

  await badge(page).locator("[data-jump-live]").click();
  await expect(badge(page)).toBeHidden();
  expect(normalDailyCalls(scenario)).toHaveLength(callsBefore);
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(liveBar.t));
  expect(Number(await chartOf(cell(page, 1)).getAttribute("data-bar-count"))).toBeGreaterThan(Number(cutCount));
});

test("Q1·Q3: D→1분·1분→D 전환 시 기준일을 이어 가고 종목을 바꾸면 시점 차단이 해제된다", async ({ page, scenario }) => {
  seed(scenario);
  await ready(page);
  const targetBar = dailyBars(scenario).at(-6)!;
  const targetDate = formatBarTime(targetBar.t, "D");

  await openCalendarAndPick(page, targetDate);
  await expect(badge(page)).toHaveAttribute("aria-label", new RegExp(targetDate));

  await cell(page, 1).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page)).toHaveAttribute("aria-label", new RegExp(targetDate));
  expect(jumpCalls(scenario).some((url) => url.searchParams.get("period") === "1m" && url.searchParams.get("date") === targetDate)).toBe(true);

  await page.keyboard.press("d");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /일$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page)).toHaveAttribute("aria-label", new RegExp(targetDate));
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(targetBar.t));

  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(COMPARE);
  const option = dialog.getByRole("option").filter({ hasText: COMPARE });
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();

  await expect(badge(page)).toBeHidden();
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
});

test("비교 종목 선이 숨지 않고 기준일에서 끝난다", async ({ page, scenario }) => {
  seed(scenario, { compare: [COMPARE] });
  await ready(page);
  await expect(cell(page, 1).locator("[data-compare-row]")).toHaveCount(1);

  const targetBar = dailyBars(scenario).at(-6)!;
  const targetDate = formatBarTime(targetBar.t, "D");
  await openCalendarAndPick(page, targetDate);

  await expect(badge(page)).toBeVisible();
  await expect(badge(page)).not.toHaveAttribute("data-compare-hidden", "");
  await expect(cell(page, 1).locator("[data-compare-row]")).toHaveCount(1);

  const compareLastT = await page.evaluate(() => {
    const probe = window.chartProbes[0]!;
    const seriesList = probe.chart.panes()[0]!.getSeries();
    const compareSeries = seriesList.find((s) => s !== probe.main && s.seriesType() === "Line");
    const last = compareSeries?.data().at(-1);
    return last && typeof last.time === "number" ? last.time : null;
  });
  expect(compareLastT).not.toBeNull();
  expect(fromChartTime(compareLastT as UTCTimestamp)).toBe(targetBar.t);
});
