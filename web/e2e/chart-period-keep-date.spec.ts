import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { barInterval } from "../src/chart/crosshairSync";
import { formatBarTime, fromChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { type Scenario, cell, chartOf, DEFAULT_LAYOUT_ID, expect, test } from "./harness";

test.use({ clockStart: "20261109130000" });

const SHOW = 50;
const SYMBOL = "005930";

interface Seeded {
  id: string;
  symbol: string;
  period: Period;
  regularHoursOnly?: boolean;
}

function settings(regularHoursOnly = false) {
  return { v: 2, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: SHOW, ...(regularHoursOnly ? { regularHoursOnly: true } : {}) };
}

function seed(scenario: Scenario, charts: Seeded[], keepDate: boolean) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const groups = charts.map((w, i) => ({ kind: "group", id: `g${i + 1}`, tabs: [w.id], active: w.id }));
  const root = groups.length === 1 ? groups[0]! : { kind: "split", dir: "row", ratio: 0.5, first: groups[0]!, second: groups[1]! };
  scenario.documents.saveLayout({
    ...layout,
    windows: charts.map((w): LayoutWindow => ({ id: w.id, link: null, kind: "chart", symbol: w.symbol, venue: "combined", period: w.period, chartSettings: settings(w.regularHoursOnly) })),
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, keepDateOnPeriodChange: keepDate, revision: ui.revision + 1 });
}

async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function ready(page: Page, charts = 1) {
  await page.goto("/");
  for (let n = 1; n <= charts; n++) await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => window.chartProbes?.length ?? 0)).toBeGreaterThanOrEqual(charts);
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}

const badge = (page: Page, n = 1) => page.locator(".dock-group, .window-frame").filter({ has: cell(page, n) }).locator("[data-jump-chip]");
const jumpCalls = (scenario: Scenario) => scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === "/api/bars/jump").map((url) => url.searchParams);
const normalCalls = (scenario: Scenario, period: Period) => scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === period);

const dailyBars = (scenario: Scenario): Bar[] => {
  const page = scenario.market.page({ symbol: SYMBOL, period: "D" });
  return page.current ? [...page.bars, page.current] : page.bars;
};
const dateBack = (scenario: Scenario, back: number) => formatBarTime(dailyBars(scenario).at(-1 - back)!.t, "D");
const lastBarOfDate = (scenario: Scenario, date: string, period: Period = "5m") => scenario.market.jumpPage({ symbol: SYMBOL, period, date }).bars.at(-1)!.t;

interface View { count: number; from: number; to: number; edgeIndex: number; edgeT: number | null }

async function viewOf(page: Page, n = 1): Promise<View> {
  return page.evaluate(({ n }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const count = Number(probe.chart.chartElement().closest("section")?.querySelector("[data-bar-count]")?.getAttribute("data-bar-count"));
    const range = probe.chart.timeScale().getVisibleLogicalRange();
    if (!range) throw new Error("보이는 범위가 없습니다");
    const edgeIndex = Math.min(Math.round(range.to), count - 1);
    const x = probe.chart.timeScale().logicalToCoordinate(edgeIndex as never);
    const edge = x === null ? null : probe.chart.timeScale().coordinateToTime(x);
    const time = typeof edge === "number" ? edge : null;
    return { count, from: range.from, to: range.to, edgeIndex, edgeT: time };
  }, { n }).then((v) => ({ ...v, edgeT: v.edgeT === null ? null : fromChartTime(v.edgeT as never) }));
}

async function scrollTo(page: Page, n: number, back: number) {
  await page.evaluate(({ n, back, show }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    const count = Number(probe?.chart.chartElement().closest("section")?.querySelector("[data-bar-count]")?.getAttribute("data-bar-count"));
    const index = count - 1 - back;
    probe?.chart.timeScale().setVisibleLogicalRange({ from: index - show + 1, to: index });
  }, { n, back, show: SHOW });
  await frames(page);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-11-09T13:00:00+09:00"));
  await page.addInitScript(installChartProbe);
});

test("토글 꺼짐이면 과거 일봉에서 5분봉으로 바꿔도 최신 봉으로 돌아가고 바로가기 요청이 없다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }], false);
  await ready(page);
  await scrollTo(page, 1, 10);

  await cell(page, 1).focus();
  await page.keyboard.press("5");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);
  const latest5m = scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!.t;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest5m));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latest5m);
});

test("토글 켜짐에서 최신 봉을 보고 있으면 주기를 바꿔도 마지막 봉이 오른쪽 끝에 있고 새 체결을 따라간다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }], true);
  await ready(page);

  await cell(page, 1).focus();
  await page.keyboard.press("5");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);

  const latest5m = scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest5m.t));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latest5m.t);
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "5m")).toBe(true);

  const nextBar = { ...latest5m, t: latest5m.t + 300 };
  scenario.live.bar(SYMBOL, nextBar, "confirmed");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(nextBar.t));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(nextBar.t);
});

test("토글 켜짐에서 오늘 과거 시각의 5분봉을 1분봉으로 바꾸면 일반 조회로 그 5분 구간 안을 오른쪽 끝에 둔다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "5m" }], true);
  await ready(page);

  await scrollTo(page, 1, 20);
  const scrolled5m = (await viewOf(page, 1)).edgeT!;
  expect(formatBarTime(scrolled5m, "D")).toBe("2026-11-09");
  const interval = barInterval(scrolled5m, "5m");

  await cell(page, 1).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);

  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBeLessThan(interval.end);
  expect((await viewOf(page, 1)).edgeT!).toBeGreaterThanOrEqual(interval.start);
  await expect(page.locator(".ui-toast")).toHaveCount(0);
});

test("토글 켜짐에서 과거 일봉을 5분봉으로 바꾸면 일반 5분 조회 없이 바로가기 모드 1회로 그 날짜를 보인다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }], true);
  await ready(page);
  const date = dateBack(scenario, 10);
  await scrollTo(page, 1, 10);

  await cell(page, 1).focus();
  await page.keyboard.press("5");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toContainText(date);
  await expect(badge(page, 1)).toHaveAttribute("aria-label", new RegExp(date));

  expect(normalCalls(scenario, "5m")).toHaveLength(0);
  expect(jumpCalls(scenario).filter((q) => !q.has("before")).map((q) => ({ period: q.get("period"), date: q.get("date") }))).toEqual([{ period: "5m", date }]);
  const expected = lastBarOfDate(scenario, date, "5m");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(expected));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(expected);
  await expect(page.locator(".ui-toast")).toHaveCount(0);
});

test("토글 켜짐에서 1분 바로가기 모드를 일봉으로 바꾸면 과거 보기 기준일과 칩을 이어 가고 그 날이 마지막 봉이다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }], true);
  await ready(page);
  const date = dateBack(scenario, 12);
  const expectedDailyT = dailyBars(scenario).at(-1 - 12)!.t;
  await scrollTo(page, 1, 12);

  await cell(page, 1).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toContainText(date);

  await page.keyboard.press("d");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /일$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toContainText(date);
  await expect(badge(page, 1)).toHaveAttribute("aria-label", new RegExp(date));
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(expectedDailyT));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(expectedDailyT);
  await expect(page.locator(".ui-toast")).toHaveCount(0);
});

test("토글 켜짐에서 1년 밖 과거 일봉을 5분봉으로 바꾸면 최신 화면이 먼저 번쩍이지 않고 폴백 토스트와 함께 최신 봉으로 돌아온다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }], true);
  await ready(page);
  const date = dateBack(scenario, 15);
  await scrollTo(page, 1, 15);

  const held = scenario.hold("/api/bars/jump");
  await cell(page, 1).focus();
  await page.keyboard.press("5");
  await held.received;
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "true");
  expect(normalCalls(scenario, "5m")).toHaveLength(0);
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "0");

  held.reply({ body: { symbol: SYMBOL, venue: "combined", period: "5m", date, bars: [], nextBefore: null, unadjustedDays: [] } });
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  await expect(page.locator(".ui-toast")).toContainText(`${date} 분봉을 받을 수 없습니다 · 분봉은 대개 최근 1년까지입니다`);

  const latest5m = scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!.t;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest5m));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latest5m);
});

test("토글 켜짐에서 휴장일 분봉 응답이 직전 영업일 봉만 주면 직전 봉을 오른쪽 끝에 두고 안내 토스트를 보인다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }], true);
  await ready(page);
  const targetDate = dateBack(scenario, 8);
  const prevDate = dateBack(scenario, 9);
  const prevEnd = lastBarOfDate(scenario, prevDate, "5m");

  scenario.on("/api/bars/jump", (req) => {
    const q = new URL(req.url()).searchParams;
    const prevPage = scenario.market.jumpPage({ symbol: SYMBOL, period: q.get("period") as Period, date: prevDate });
    return { body: { ...prevPage, date: q.get("date") } };
  });

  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("5");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toContainText(targetDate);
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(prevEnd);
  await expect(page.locator(".ui-toast")).toContainText("직전 봉까지");
});

test("진행 중인 바로가기와 대상 차트의 주기 전환이 겹치면 앞 바로가기가 취소되고 화면이 섞이지 않는다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }, { id: "cell-1", symbol: SYMBOL, period: "5m" }], true);
  await ready(page, 2);
  const date = dateBack(scenario, 8);
  const held = scenario.hold("/api/bars/jump");

  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await held.received;
  await expect(badge(page, 2)).toHaveAttribute("data-receiving", "");

  await cell(page, 2).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toBeHidden();
  const settled = await chartOf(cell(page, 2)).getAttribute("data-last-bar-t");

  held.reply({ body: scenario.market.jumpPage({ symbol: SYMBOL, period: "5m", date }) });
  await frames(page);
  await expect(badge(page, 2)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", settled!);
  await expect(page.locator(".ui-toast")).toHaveCount(0);
});

test("settleKeep 과거 봉 이어 받기 중 다른 차트의 바로가기가 들어오면 로딩이 멈추지 않고 옮긴 날짜로 완료된다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "W" }, { id: "cell-1", symbol: SYMBOL, period: "W" }], true);
  await ready(page, 2);

  const heldOlder = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D" && url.searchParams.has("before"));
  await scrollTo(page, 2, 130);
  await cell(page, 2).focus();
  await page.keyboard.press("d");
  await heldOlder.received;
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /일$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "true");

  await scrollTo(page, 1, 2);
  const jumpedWeek = (await viewOf(page, 1)).edgeT!;
  const jumpedInterval = barInterval(jumpedWeek, "W");
  const expectedDailyT = dailyBars(scenario).filter((bar) => bar.t < jumpedInterval.end).at(-1)!.t;

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expectedDailyT);
});

test("토글 켜짐에서 일반 모드 정규장 필터 결과 봉이 모두 비면 영구 로딩 대신 빈 봉 오류를 보인다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "5m", regularHoursOnly: true }], true);
  await ready(page);

  await scrollTo(page, 1, 10);
  const preMarket1 = Date.parse("2026-11-09T08:30:00+09:00") / 1000;
  const preMarket0 = Date.parse("2026-11-09T08:20:00+09:00") / 1000;
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", (req) => {
    const before = new URL(req.url()).searchParams.get("before");
    if (before === null) {
      return {
        body: {
          symbol: SYMBOL,
          venue: "combined",
          period: "1m",
          bars: [{ t: preMarket1, o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 10 }],
          current: null,
          nextBefore: preMarket1,
          seq: null,
        },
      };
    }
    return {
      body: {
        symbol: SYMBOL,
        venue: "combined",
        period: "1m",
        bars: [{ t: preMarket0, o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 10 }],
        current: null,
        nextBefore: null,
        seq: null,
      },
    };
  });

  await cell(page, 1).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 1)).toContainText("받은 봉이 없습니다");
});

test("토글 켜짐에서 일→주→월을 빠르게 연속 전환해도 보던 과거 날짜를 유지한다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "D" }], true);
  await ready(page);

  await scrollTo(page, 1, 45);
  const scrolledDailyT = (await viewOf(page, 1)).edgeT!;
  const targetInterval = barInterval(scrolledDailyT, "D");
  const monthlyPage = scenario.market.page({ symbol: SYMBOL, period: "M" });
  const monthlyBars = monthlyPage.current ? [...monthlyPage.bars, monthlyPage.current] : monthlyPage.bars;
  const expectedMonthlyT = monthlyBars.filter((bar) => bar.t < targetInterval.end).at(-1)!.t;
  expect(expectedMonthlyT).toBeLessThan(monthlyBars.at(-1)!.t);

  const heldW = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "W");
  await cell(page, 1).focus();
  await page.keyboard.press("w");
  await heldW.received;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "0");

  await page.keyboard.press("m");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /월$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(expectedMonthlyT);
});

test("토글 켜짐에서 5분→15분→30분을 빠르게 연속 전환해도 보던 시각 구간을 유지한다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "5m" }], true);
  await ready(page);

  await scrollTo(page, 1, 20);
  const scrolled5mT = (await viewOf(page, 1)).edgeT!;
  const targetInterval = barInterval(scrolled5mT, "5m");
  const page30m = scenario.market.page({ symbol: SYMBOL, period: "30m" });
  const bars30m = page30m.current ? [...page30m.bars, page30m.current] : page30m.bars;
  const expected30mT = bars30m.filter((bar) => bar.t < targetInterval.end).at(-1)!.t;
  expect(expected30mT).toBeLessThan(bars30m.at(-1)!.t);

  const held15m = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "15m");
  await cell(page, 1).focus();
  await page.keyboard.press("Shift+Digit1");
  await held15m.received;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", "0");

  await page.keyboard.press("Shift+Digit3");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /30분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(expected30mT);
});

for (const { key, period, name } of [
  { key: "1", period: "1m", name: "1분" },
  { key: "Shift+Digit1", period: "15m", name: "15분" },
] as const) {
  test(`토글 꺼짐이면 과거 날짜로 스크롤한 5분봉을 ${name}으로 바꿔도 바로가기 모드 없이 최신 봉을 보인다`, async ({ page, scenario }) => {
    seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "5m" }], false);
    await ready(page);

    const page5m = scenario.market.page({ symbol: SYMBOL, period: "5m" });
    const all5m = page5m.current ? [...page5m.bars, page5m.current] : page5m.bars;
    const pastIdx = all5m.findLastIndex((b) => formatBarTime(b.t, "D") < "2026-11-09");
    expect(pastIdx).toBeGreaterThanOrEqual(SHOW);
    await scrollTo(page, 1, all5m.length - 1 - pastIdx);
    expect((await viewOf(page, 1)).edgeT).toBe(all5m[pastIdx]!.t);

    await cell(page, 1).focus();
    await page.keyboard.press(key);
    await expect(cell(page, 1)).toHaveAttribute("aria-label", new RegExp(`${name}$`));
    await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
    await expect(badge(page, 1)).toBeHidden();
    expect(jumpCalls(scenario)).toEqual([]);
    const latest = scenario.market.page({ symbol: SYMBOL, period }).current!.t;
    await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latest);
  });
}

test("토글 켜짐에서 과거 날짜로 스크롤한 5분봉을 1분·15분으로 바꾸면 실시간을 유지한 채 구간에 맞춘다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "5m" }], true);
  await ready(page);

  const page5m = scenario.market.page({ symbol: SYMBOL, period: "5m" });
  const all5m = page5m.current ? [...page5m.bars, page5m.current] : page5m.bars;
  const pastIdx = all5m.findLastIndex((b) => formatBarTime(b.t, "D") < "2026-11-09");
  expect(pastIdx).toBeGreaterThanOrEqual(SHOW);
  const pastDate = formatBarTime(all5m[pastIdx]!.t, "D");
  await scrollTo(page, 1, all5m.length - 1 - pastIdx);
  const scrolled5mT = (await viewOf(page, 1)).edgeT!;
  expect(formatBarTime(scrolled5mT, "D")).toBe(pastDate);
  const scrolledInterval = barInterval(scrolled5mT, "5m");

  await cell(page, 1).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);
  const latest1m = scenario.market.page({ symbol: SYMBOL, period: "1m" }).current!.t;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest1m));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBeLessThan(scrolledInterval.end);
  expect((await viewOf(page, 1)).edgeT!).toBeGreaterThanOrEqual(scrolledInterval.start);

  await page.keyboard.press("Shift+Digit1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /15분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);
  const latest15m = scenario.market.page({ symbol: SYMBOL, period: "15m" }).current!.t;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest15m));
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe(pastDate);

  const expectedDailyT = dailyBars(scenario).find((b) => formatBarTime(b.t, "D") === pastDate)!.t;
  await page.keyboard.press("d");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /일$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(dailyBars(scenario).at(-1)!.t));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(expectedDailyT);

  await page.keyboard.press("w");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /주$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  const weeklyPage = scenario.market.page({ symbol: SYMBOL, period: "W" });
  const expectedWeeklyT = weeklyPage.bars.filter((bar) => bar.t <= expectedDailyT).at(-1)!.t;
  expect(expectedWeeklyT).toBeLessThan(weeklyPage.current!.t);
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(expectedWeeklyT);
});

test("토글 켜짐에서 2거래일 전으로 스크롤한 1분봉을 3분봉으로 바꾸면 실시간 구독과 위치를 유지한다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "1m" }], true);
  const targetDate = dateBack(scenario, 2);
  const wide1m = scenario.market.page({ symbol: SYMBOL, period: "1m", limit: 3000 });
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m" && !url.searchParams.has("before"), () => ({ body: wide1m }));
  await ready(page);

  const all1m = wide1m.current ? [...wide1m.bars, wide1m.current] : wide1m.bars;
  const targetIdx = all1m.findLastIndex((b) => formatBarTime(b.t, "D") === targetDate);
  expect(targetIdx).toBeGreaterThanOrEqual(SHOW);
  await scrollTo(page, 1, all1m.length - 1 - targetIdx);
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe(targetDate);

  await cell(page, 1).focus();
  await page.keyboard.press("3");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /3분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe(targetDate);
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "3m")).toBe(true);

  const latest3m = scenario.market.page({ symbol: SYMBOL, period: "3m" }).current!;
  const nextBar = { ...latest3m, t: latest3m.t + 180 };
  scenario.live.bar(SYMBOL, nextBar, "confirmed");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(nextBar.t));
});

test("토글 켜짐에서 실시간 분봉 이어 받기가 한도를 넘으면 최신 봉을 보이고 토스트 버튼으로 바로가기 모드에 든다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "1m" }], true);
  const targetDate = dateBack(scenario, 20);
  const targetT = lastBarOfDate(scenario, targetDate, "1m");
  const latest1mPage = scenario.market.page({ symbol: SYMBOL, period: "1m" });
  const synthetic1mBars: Bar[] = [
    ...Array.from({ length: SHOW + 1 }, (_, i) => ({ t: targetT - (SHOW - i) * 60, o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 100 })),
    ...latest1mPage.bars,
  ];
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m" && !url.searchParams.has("before"), () => ({
    body: { ...latest1mPage, bars: synthetic1mBars, nextBefore: null },
  }));

  const latest3mPage = scenario.market.page({ symbol: SYMBOL, period: "3m" });
  const latest3m = latest3mPage.current!;
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "3m", (req) => {
    const beforeParam = new URL(req.url()).searchParams.get("before");
    if (beforeParam === null) {
      return { body: { ...latest3mPage, nextBefore: latest3mPage.bars[0]!.t } };
    }
    const prevT = Number(beforeParam) - 180;
    return {
      body: {
        symbol: SYMBOL,
        venue: "combined",
        period: "3m",
        bars: [{ t: prevT, o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 100 }],
        current: null,
        nextBefore: prevT,
        seq: null,
      },
    };
  });

  await ready(page);
  const total1m = synthetic1mBars.length + (latest1mPage.current ? 1 : 0);
  await scrollTo(page, 1, total1m - 1 - SHOW);
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe(targetDate);

  await cell(page, 1).focus();
  await page.keyboard.press("3");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /3분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest3m.t));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latest3m.t);

  const toast = page.locator(".ui-toast");
  await expect(toast).toContainText(targetDate);
  await expect(toast).toContainText("이어 받기 한도");
  await toast.getByRole("button", { name: `${targetDate}로 이동` }).click();
  await expect(badge(page, 1)).toBeVisible();
  await expect(badge(page, 1)).toContainText(targetDate);
});
