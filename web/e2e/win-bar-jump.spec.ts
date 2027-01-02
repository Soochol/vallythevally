import { toasts } from "./fixtures/toasts";
import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { barInterval } from "../src/chart/crosshairSync";
import { formatBarTime, fromChartTime, toChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { type Scenario, activateWindowById, cell, chartOf, DEFAULT_LAYOUT_ID, dragTowardPast, expect, test, windowHeaderById } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const SHOW = 50;
const SYMBOL = "005930";
const NO_TARGET = "같은 종목의 더 짧은 주기 차트가 없습니다";

interface Seeded {
  id: string;
  symbol: string;
  period: Period;
  compare?: string[];
  visibleBars?: number | null;
}

function settings(compare: string[] = [], visibleBars: number | null = SHOW) {
  return { v: 2, style: "candle", scale: "normal", indicators: [], compare, panels: [], visibleBars };
}

function seed(scenario: Scenario, shown: Seeded[], hidden: Seeded[] = []) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const groups = shown.map((w, i) => ({ kind: "group", id: `g${i + 1}`, tabs: [w.id, ...(i === shown.length - 1 ? hidden.map((h) => h.id) : [])], active: w.id }));
  const stack = (nodes: object[]): object => (nodes.length === 1 ? nodes[0]! : { kind: "split", dir: "column", ratio: 1 / nodes.length, first: nodes[0], second: stack(nodes.slice(1)) });
  const root = groups.length === 1 ? groups[0] : { kind: "split", dir: "row", ratio: 0.5, first: groups[0], second: stack(groups.slice(1)) };
  scenario.documents.saveLayout({
    ...layout,
    windows: [...shown, ...hidden].map((w): LayoutWindow => ({ id: w.id, link: null, kind: "chart", symbol: w.symbol, venue: "combined", period: w.period, chartSettings: settings(w.compare, w.visibleBars) })),
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
}

const DAILY: Seeded = { id: "cell-0", symbol: SYMBOL, period: "D" };
const MINUTE: Seeded = { id: "cell-1", symbol: SYMBOL, period: "5m" };

async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function ready(page: Page, charts = 2) {
  await page.goto("/chart");
  for (let n = 1; n <= charts; n++) await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => window.chartProbes?.length ?? 0)).toBeGreaterThanOrEqual(charts);
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}

const badge = (page: Page, n: number) => page.locator(".dock-group, .window-frame").filter({ has: cell(page, n) }).locator("[data-jump-chip]");
const calTrigger = (page: Page, n: number) => page.locator(".dock-group, .window-frame").filter({ has: cell(page, n) }).locator("[data-jump-cal-trigger]");
const jumpCalendar = (page: Page) => page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
const jumpTooltip = (page: Page) => page.getByRole("tooltip");
const jumpCalls = (scenario: Scenario) => scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === "/api/bars/jump").map((url) => url.searchParams);
const dailyBars = (scenario: Scenario): Bar[] => {
  const page = scenario.market.page({ symbol: SYMBOL, period: "D" });
  return page.current ? [...page.bars, page.current] : page.bars;
};
const dateBack = (scenario: Scenario, back: number) => formatBarTime(dailyBars(scenario).at(-1 - back)!.t, "D");
const lastBarOfDate = (scenario: Scenario, date: string, period: Period = "5m") => scenario.market.jumpPage({ symbol: SYMBOL, period, date }).bars.at(-1)!.t;

interface View { count: number; from: number; to: number; edgeIndex: number; edgeT: number | null; shown: number }

async function viewOf(page: Page, n: number): Promise<View> {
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
    return { count, from: range.from, to: range.to, edgeIndex, edgeT: time, shown: edgeIndex - Math.round(range.from) + 1 };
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

async function pointOnBar(page: Page, n: number, t: number) {
  const point = await page.evaluate(({ n, time }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    const x = probe?.chart.timeScale().timeToCoordinate(time);
    const box = probe?.chart.chartElement().getBoundingClientRect();
    if (!probe || x === null || x === undefined || !box) throw new Error("가리킬 봉이 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.4 };
  }, { n, time: toChartTime(t) });
  return point;
}

async function openJumpMenu(page: Page, scenario: Scenario, clickedBack: number) {
  const clicked = dailyBars(scenario);
  const bar = clicked.at(-1 - clickedBack)!;
  const point = await pointOnBar(page, 1, bar.t);
  await page.mouse.click(point.x, point.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  return menu;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-11-09T10:00:00+09:00"));
  await page.addInitScript(installChartProbe);
});

test("일봉에서 우클릭하면 이 날로 과거 보기와 같은 누른 봉 날짜로 이름이 붙고, 고르면 분봉 차트가 그 날을 오른쪽 끝에 두고 바로가기 모드에 든다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const back = 20;
  const date = dateBack(scenario, back);
  await scrollTo(page, 1, 8);
  const menu = await openJumpMenu(page, scenario, back);
  await expect(menu.getByRole("menuitem", { name: `이 날로 과거 보기 · ${date}` })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: `분봉차트에서 보기 · ${date}` })).toBeVisible();
  await menu.getByRole("menuitem", { name: `분봉차트에서 보기 · ${date}` }).click();

  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 2)).toHaveAttribute("aria-label", new RegExp(date));
  const expected = lastBarOfDate(scenario, date);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(expected));
  expect(jumpCalls(scenario).map((q) => ({ symbol: q.get("symbol"), period: q.get("period"), date: q.get("date"), before: q.get("before") }))).toEqual([{ symbol: SYMBOL, period: "5m", date, before: null }]);
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expected);
  expect((await viewOf(page, 2)).shown).toBe(SHOW);
  await expect(toasts(page)).toContainText(`5분 차트를 ${date} 기준으로 옮겼습니다`);
  const afterDate = Date.parse(`${date}T00:00:00+09:00`) / 1000 + 86400;
  expect(expected).toBeLessThan(afterDate);

  const before = (await viewOf(page, 2)).count;
  await dragTowardPast(page, chartOf(cell(page, 2)), async () => {
    expect(jumpCalls(scenario).some((q) => q.get("before") !== null)).toBe(true);
  });
  const older = jumpCalls(scenario).find((q) => q.get("before") !== null)!;
  expect(older.get("date")).toBe(date);
  await expect.poll(async () => (await viewOf(page, 2)).count).toBeGreaterThan(before);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(expected));
  expect(scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "5m")).toBe(false);
});

test("모드 중에는 실시간 프레임이 와도 봉이 늘지 않고, 뱃지를 닫으면 최신 페이지를 다시 받고 실시간 봉이 다시 붙는다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const latest = scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!;
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await (await openJumpMenu(page, scenario, 8)).getByRole("menuitem", { name: /^분봉차트에서 보기 · / }).click();
  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 2)).toHaveAttribute("aria-label", new RegExp(date));
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, date)));
  const inMode = (await viewOf(page, 2)).count;

  const delivered = scenario.live.bar(SYMBOL, { ...latest, t: latest.t + 300 });
  expect(delivered).toBe(1);
  await frames(page);
  expect((await viewOf(page, 2)).count).toBe(inMode);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, date)));

  const normalBefore = scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/bars" && new URL(r.url()).searchParams.get("period") === "5m").length;
  await badge(page, 2).locator("[data-jump-live]").click();
  await expect(badge(page, 2)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(latest.t));
  expect(scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/bars" && new URL(r.url()).searchParams.get("period") === "5m").length).toBeGreaterThan(normalBefore);
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "5m")).toBe(true);
  scenario.live.bar(SYMBOL, { ...latest, t: latest.t + 300 }, "confirmed");
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(latest.t + 300));
});

test("수정주가를 반영하지 못한 날짜가 있으면 칩에 부가 표식을 띄우고 날짜 버튼 초점 툴팁에 날짜를 안내한다", async ({ page, scenario }) => {
  scenario.on("/api/bars/jump", (request) => {
    const q = new URL(request.url()).searchParams;
    const page = scenario.market.jumpPage({ symbol: q.get("symbol")!, period: q.get("period") as Period, date: q.get("date")!, before: q.has("before") ? Number(q.get("before")) : null });
    return { body: { ...page, unadjustedDays: ["2026-10-28"] } };
  });
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  await scrollTo(page, 1, 8);
  await (await openJumpMenu(page, scenario, 8)).getByRole("menuitem", { name: /^분봉차트에서 보기 · / }).click();
  await expect(badge(page, 2)).toHaveAttribute("data-unadjusted", "");
  await expect(badge(page, 2).locator("[data-jump-unadjusted-mark]")).toHaveText("*");
  await expect(badge(page, 2).locator(".chart-jump-chip-extra, .chart-jump-chip-dot, .chart-jump-live-dot, .chart-jump-pill-sep")).toHaveCount(0);
  await badge(page, 2).hover();
  await expect(jumpTooltip(page)).toHaveCount(0);
  await page.mouse.move(0, 0);
  await badge(page, 2).locator("[data-jump-date]").focus();
  await expect(jumpTooltip(page)).toHaveCount(1);
  await expect(jumpTooltip(page)).toContainText("일부 날짜 수정주가 미반영");
  await expect(jumpTooltip(page)).toContainText("2026-10-28");
});

test("비교 종목이 있는 분봉 차트는 모드 중 비교 선이 숨고 칩·툴팁이 알리며, 클릭하면 비교 선이 돌아온다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, { ...MINUTE, compare: ["000660"] }]);
  await ready(page);
  const rows = cell(page, 2).locator("[data-compare-row]");
  await expect(rows).toHaveCount(1);
  await scrollTo(page, 1, 8);
  await (await openJumpMenu(page, scenario, 8)).getByRole("menuitem", { name: /^분봉차트에서 보기 · / }).click();
  await expect(badge(page, 2)).toHaveAttribute("data-compare-hidden", "");
  await badge(page, 2).locator("[data-jump-date]").focus();
  await expect(jumpTooltip(page)).toContainText("비교 종목 숨김");
  await expect(rows).toHaveCount(0);
  await badge(page, 2).locator("[data-jump-live]").click();
  await expect(badge(page, 2)).toBeHidden();
  await expect(rows).toHaveCount(1);
});

test("Alt+G는 포인터가 다른 봉 위에 있어도 차트 밖에 있어도 화면 오른쪽 끝 봉 날짜로 간다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  const point = await pointOnBar(page, 1, dailyBars(scenario).at(-1 - 20)!.t);
  await page.mouse.move(point.x, point.y);
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 2)).toHaveAttribute("aria-label", new RegExp(date));
  expect(jumpCalls(scenario).map((q) => q.get("date"))).toEqual([date]);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, date)));

  await badge(page, 2).locator("[data-jump-live]").click();
  await expect(badge(page, 2)).toBeHidden();
  await cell(page, 1).focus();
  await page.mouse.move(2, 2);
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 2)).toHaveAttribute("aria-label", new RegExp(date));
  expect(jumpCalls(scenario).map((q) => q.get("date"))).toEqual([date, date]);
});

test("Alt+G는 처음 화면에서 마지막 봉, 곧 오늘이라 모드 없이 화면만 옮기고 /api/bars/jump를 부르지 않는다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const target = chartOf(cell(page, 2));
  await scrollTo(page, 2, 60);
  expect((await viewOf(page, 2)).edgeT).not.toBe(Number(await target.getAttribute("data-last-bar-t")));
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(Number(await target.getAttribute("data-last-bar-t")));
  await expect(toasts(page)).toContainText("5분 차트를 2026-11-09 기준으로 옮겼습니다");
  await expect(badge(page, 2)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);
  expect((await viewOf(page, 2)).shown).toBe(SHOW);
});

test("분봉 차트가 이미 가진 날짜(어제 등)로 가면 /api/bars/jump를 부르지 않고 화면만 옮긴다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 1);
  await scrollTo(page, 1, 1);
  await (await openJumpMenu(page, scenario, 1)).getByRole("menuitem", { name: `분봉차트에서 보기 · ${date}` }).click();
  const expected = lastBarOfDate(scenario, date);
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expected);
  expect(jumpCalls(scenario)).toEqual([]);
  await expect(badge(page, 2)).toBeHidden();
  await expect(toasts(page)).toContainText(`5분 차트를 ${date} 기준으로 옮겼습니다`);

  const view = await viewOf(page, 2);
  expect(view.shown).toBe(SHOW);
  expect(view.count - 1).toBeGreaterThan(view.edgeIndex);
  expect(Math.abs(view.to - view.edgeIndex)).toBeLessThan(0.01);
  const hidden = await page.evaluate(({ n }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    const next = probe?.chart.timeScale().getVisibleLogicalRange();
    return next ? Math.floor(next.to + 0.5 + 1e-6) : null;
  }, { n: 2 });
  expect(hidden).toBe(view.edgeIndex);

  const box = (await chartOf(cell(page, 2)).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await viewOf(page, 2)).to).toBeGreaterThan(view.to + 3);
  expect((await viewOf(page, 2)).edgeT).toBeGreaterThan(expected);
});

test("다른 종목의 분봉 차트는 움직이지 않는다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE, { id: "cell-2", symbol: "000660", period: "5m" }]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 2)).toHaveAttribute("aria-label", new RegExp(date));
  expect(jumpCalls(scenario).map((q) => q.get("symbol"))).toEqual([SYMBOL]);
  await expect(chartOf(cell(page, 3))).toHaveAttribute("data-last-bar-t", String(scenario.market.page({ symbol: "000660", period: "5m" }).current!.t));
});

test("같은 종목의 더 짧은 주기 차트가 없으면 알림만 보이고 봉 요청이 나가지 않으며 메뉴 이동 항목도 숨겨진다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, { id: "cell-1", symbol: "000660", period: "5m" }]);
  await ready(page);
  const barRequests = () => scenario.requests.filter((r) => new URL(r.url()).pathname.startsWith("/api/bars")).length;
  const requests = barRequests();
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(toasts(page)).toContainText(NO_TARGET);
  expect(barRequests()).toBe(requests);
  const menu = await openJumpMenu(page, scenario, 8);
  await expect(menu.getByRole("menuitem", { name: /차트에서 보기/ })).toHaveCount(0);
});

test("같은 종목의 더 짧은 주기 차트가 2개 이상이어도 모두 분봉이면 분봉차트에서 보기가 표시된다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE, { id: "cell-2", symbol: SYMBOL, period: "1m" }]);
  await ready(page, 3);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  const menu = await openJumpMenu(page, scenario, 8);
  await expect(menu.getByRole("menuitem", { name: `분봉차트에서 보기 · ${date}` })).toBeVisible();
});

test("빈 첫 페이지면 모드에 들지 않고 키움이 주지 않는다는 알림을 보인다", async ({ page, scenario }) => {
  scenario.on("/api/bars/jump", (request) => {
    const q = new URL(request.url()).searchParams;
    return { body: { symbol: SYMBOL, venue: "combined", period: q.get("period"), date: q.get("date"), bars: [], nextBefore: null, unadjustedDays: [] } };
  });
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  const last = Number(await chartOf(cell(page, 2)).getAttribute("data-last-bar-t"));
  await scrollTo(page, 1, 8);
  await (await openJumpMenu(page, scenario, 8)).getByRole("menuitem", { name: /^분봉차트에서 보기 · / }).click();
  await expect(toasts(page)).toContainText(`${date} 분봉을 받을 수 없습니다`);
  const failure = cell(page, 1).getByTestId("jump-failure");
  await expect(failure).toHaveText(`${date} 분봉을 받을 수 없습니다 · 분봉은 대개 최근 1년까지입니다`);
  await expect(failure).toBeInViewport({ ratio: 1 });
  await expect(cell(page, 2).getByTestId("jump-failure")).toHaveCount(0);
  await expect(failure.locator(".jump-failure-dot")).toBeVisible();
  await page.setViewportSize({ width: 820, height: 620 });
  await expect(failure.locator(".jump-failure-dot")).toBeHidden();
  await expect(failure).toBeInViewport({ ratio: 1 });
  await expect(badge(page, 2)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(last));
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "5m")).toBe(true);
});

test("분봉 차트의 달력에서 1년보다 이른 날짜를 고르면 1년까지라고 알리고 보던 봉을 그대로 둔다", async ({ page, scenario }) => {
  scenario.on("/api/bars/jump", (request) => {
    const q = new URL(request.url()).searchParams;
    return { body: { symbol: SYMBOL, venue: "combined", period: q.get("period"), date: q.get("date"), bars: [], nextBefore: null, unadjustedDays: [] } };
  });
  seed(scenario, [MINUTE]);
  await ready(page, 1);
  const chart = chartOf(cell(page, 1));
  const count = (await chart.getAttribute("data-bar-count"))!;
  const last = (await chart.getAttribute("data-last-bar-t"))!;
  await calTrigger(page, 1).click();
  const cal = jumpCalendar(page);
  for (let month = 0; month < 13; month++) await cal.getByRole("button", { name: "이전 달", exact: true }).click();
  await cal.locator('[data-date="2025-10-10"]').click();
  await expect(toasts(page)).toContainText("2025-10-10 분봉을 받을 수 없습니다 · 분봉은 대개 최근 1년까지입니다");
  await expect(cell(page, 1).getByTestId("jump-failure")).toBeInViewport({ ratio: 1 });
  await expect(toasts(page)).not.toContainText("분봉을 받지 못했습니다");
  await expect(badge(page, 1)).toBeHidden();
  await expect(chart).toHaveAttribute("data-bar-count", count);
  await expect(chart).toHaveAttribute("data-last-bar-t", last);
});

test("받는 동안 대상 차트의 주기를 바꾸면 바꾼 주기의 차트에 뱃지가 없고 옛 응답으로 움직이지 않는다", async ({ page, scenario }) => {
  const held = scenario.hold("/api/bars/jump");
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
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
});

test("고르지 않은 탭에 숨은 분봉 차트도 모드에 들고, 그 탭을 고르면 그 날이 오른쪽 끝이고 뱃지가 보인다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, { id: "cell-2", symbol: "000810", period: "D" }], [MINUTE]);
  await ready(page, 2);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect.poll(() => jumpCalls(scenario).map((q) => q.get("date"))).toEqual([date]);
  await activateWindowById(page, "cell-1");
  await expect(cell(page, 3)).toBeVisible();
  await expect(badge(page, 3)).toContainText(date);
  const expected = lastBarOfDate(scenario, date);
  await expect(chartOf(cell(page, 3))).toHaveAttribute("data-last-bar-t", String(expected));
  await expect.poll(async () => (await viewOf(page, 3)).edgeT).toBe(expected);
  expect((await viewOf(page, 3)).shown).toBe(SHOW);
});

test("새로고침하면 모드가 풀린 평소 화면이다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toBeVisible();
  await page.reload();
  await ready(page);
  await expect(badge(page, 2)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!.t));
});

test("주봉에서 가면 일봉 차트가 그 주 끝까지 과거 봉을 이어 받아 오른쪽 끝에 두고, 모드에는 들지 않는다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "W" }, { id: "cell-1", symbol: SYMBOL, period: "D" }]);
  await ready(page);
  const weeks = scenario.market.page({ symbol: SYMBOL, period: "W" });
  const back = 130;
  const week = [...weeks.bars, weeks.current!].at(-1 - back)!;
  const interval = barInterval(week.t, "W");
  const all = scenario.market.page({ symbol: SYMBOL, period: "D", limit: 6000 });
  const expected = [...all.bars].filter((bar) => bar.t < interval.end).at(-1)!.t;
  const held = Number(await chartOf(cell(page, 2)).getAttribute("data-bar-count"));
  expect(Number(await chartOf(cell(page, 2)).getAttribute("data-first-bar-t"))).toBeGreaterThan(expected);
  await scrollTo(page, 1, back);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(toasts(page)).toContainText("일 차트를");
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expected);
  expect((await viewOf(page, 2)).count).toBeGreaterThan(held);
  expect((await viewOf(page, 2)).shown).toBe(SHOW);
  await expect(badge(page, 2)).toBeHidden();
  expect(jumpCalls(scenario)).toEqual([]);
  expect(scenario.requests.filter((r) => new URL(r.url()).searchParams.get("period") === "D" && new URL(r.url()).searchParams.has("before")).length).toBeGreaterThan(0);
});

test("모드 중 더 이른 날짜로 바로가기하면 새 기준일로 다시 받아 뱃지와 화면이 그 날짜가 된다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const first = dateBack(scenario, 8);
  const earlier = dateBack(scenario, 9);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toContainText(first);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, first)));

  await scrollTo(page, 1, 9);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toContainText(earlier);
  expect(jumpCalls(scenario).map((q) => q.get("date"))).toEqual([first, earlier]);
  const expected = lastBarOfDate(scenario, earlier);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(expected));
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expected);
  expect((await viewOf(page, 2)).shown).toBe(SHOW);
});

test("모드 중 새 기준일을 받는 동안 칩에 앞 기준일의 수정주가 미반영 경고가 남지 않는다", async ({ page, scenario }) => {
  scenario.on("/api/bars/jump", (request) => {
    const q = new URL(request.url()).searchParams;
    const jump = scenario.market.jumpPage({ symbol: q.get("symbol")!, period: q.get("period") as Period, date: q.get("date")!, before: q.has("before") ? Number(q.get("before")) : null });
    return { body: { ...jump, unadjustedDays: ["2026-10-28"] } };
  });
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toHaveAttribute("data-unadjusted", "");
  scenario.hold("/api/bars/jump");
  await scrollTo(page, 1, 9);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toHaveAttribute("data-receiving", "");
  await expect(badge(page, 2)).not.toHaveAttribute("data-unadjusted", "");
});

test("과거 보기 칩은 차트 창 머리에 인라인으로 붙어 캔버스를 가리지 않고 범례를 밀지 않으며 날짜 버튼 초점에서 상세 툴팁을 보인다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const legendBoxBeforeJump = (await cell(page, 2).locator(".chart-legend").boundingBox())!;
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  const jumpBadge = badge(page, 2);
  await expect(jumpBadge).toBeVisible();
  await expect(jumpBadge).toContainText(date);
  await expect(jumpBadge.locator(".chart-jump-date-full")).toBeVisible();
  await expect(jumpBadge.locator(".chart-jump-date-dow")).toBeVisible();
  await expect(cell(page, 2).locator("[data-jump-chip]")).toHaveCount(0);
  await frames(page);

  const chipStyle = await jumpBadge.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, borderWidth: cs.borderTopWidth };
  });
  expect(chipStyle.bg).toBe(await page.evaluate(() => { const probe = document.createElement("i"); probe.style.background = "var(--accent-soft)"; document.body.append(probe); const bg = getComputedStyle(probe).backgroundColor; probe.remove(); return bg; }));
  expect(chipStyle.borderWidth).toBe("0px");

  const chartBox = (await chartOf(cell(page, 2)).boundingBox())!;
  const headerBox = (await page.locator("[data-canvas-window]").filter({ has: cell(page, 2) }).locator(".window-head").boundingBox())!;
  const badgeBox = (await jumpBadge.boundingBox())!;
  const legendBox = (await cell(page, 2).locator(".chart-legend").boundingBox())!;
  expect(Math.abs(legendBox.y - legendBoxBeforeJump.y)).toBeLessThanOrEqual(0.5);
  expect(badgeBox.y).toBeGreaterThanOrEqual(headerBox.y - 0.5);
  expect(badgeBox.y + badgeBox.height).toBeLessThanOrEqual(chartBox.y + 1);

  const axisWidth = await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 2: "));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    return probe.chart.priceScale("right").width();
  });
  const plotWidth = chartBox.width - axisWidth;
  for (const ratio of [0.2, 0.45, 0.7]) {
    await page.mouse.move(chartBox.x + plotWidth * ratio, chartBox.y + chartBox.height * 0.5);
    await frames(page);
    const hoveredBox = (await jumpBadge.boundingBox())!;
    expect(Math.abs(hoveredBox.x - badgeBox.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(hoveredBox.y - badgeBox.y)).toBeLessThanOrEqual(0.5);
  }

  await jumpBadge.hover();
  await expect(jumpTooltip(page)).toHaveCount(0);
  await page.mouse.move(0, 0);
  await jumpBadge.locator("[data-jump-date]").focus();
  await expect(jumpTooltip(page)).toHaveCount(1);
  await expect(jumpTooltip(page)).toBeVisible();
  await expect(jumpTooltip(page)).toContainText(`과거 보기 · ${date}`);
  await expect(jumpTooltip(page)).toContainText("실시간 멈춤 · 오늘 기준 수정주가");
});

test("과거 보기 칩은 좁은 분할 폭에서도 창 머리 안에서 캔버스를 침범하지 않는다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  const jumpBadge = badge(page, 2);
  await expect(jumpBadge).toBeVisible();
  await expect(jumpBadge).toContainText(date);

  for (const width of [1440, 1040, 820, 780]) {
    await page.setViewportSize({ width, height: 900 });
    await frames(page);
    const chartBox = (await chartOf(cell(page, 2)).boundingBox())!;
    const badgeBox = (await jumpBadge.boundingBox())!;
    expect(badgeBox.height).toBeLessThanOrEqual(24);
    expect(badgeBox.y + badgeBox.height).toBeLessThanOrEqual(chartBox.y + 1);
    expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(chartBox.x + chartBox.width + 1);
  }
  await expect(jumpBadge.locator(".chart-jump-date-short")).toBeVisible();
  await expect(jumpBadge.locator(".chart-jump-date-full")).toBeHidden();
  await expect(jumpBadge.locator(".chart-jump-live-label")).toBeHidden();
  await expect(jumpBadge.locator("[data-jump-live] svg")).toBeVisible();
});

test("과거 보기 중 분봉 주기를 바꿔도 과거 날짜·칩·비교 숨김이 유지되고 클릭하면 현재 분봉의 실시간으로 돌아온다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, { ...MINUTE, compare: ["000660"] }]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 2)).toHaveAttribute("data-compare-hidden", "");
  await expect(cell(page, 2).locator("[data-compare-row]")).toHaveCount(0);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, date, "5m")));

  const normalBarsBeforeSwitch = scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/bars" && new URL(r.url()).searchParams.get("symbol") === SYMBOL).length;

  await cell(page, 2).focus();
  const switches: readonly { key: string; period: Period; label: RegExp }[] = [
    { key: "1", period: "1m", label: /1분$/ },
    { key: "2", period: "3m", label: /3분$/ },
    { key: "5", period: "15m", label: /15분$/ },
  ];
  for (const next of switches) {
    await page.keyboard.press(next.key);
    await expect(cell(page, 2)).toHaveAttribute("aria-label", next.label);
    await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
    await expect(badge(page, 2)).toContainText(date);
    await expect(badge(page, 2)).toHaveAttribute("data-compare-hidden", "");
    await expect(cell(page, 2).locator("[data-compare-row]")).toHaveCount(0);
    const expectedEnd = lastBarOfDate(scenario, date, next.period);
    await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(expectedEnd));
    await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expectedEnd);
    expect(scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === next.period)).toBe(false);
  }

  expect(jumpCalls(scenario).map((q) => ({ period: q.get("period"), date: q.get("date") }))).toEqual([
    { period: "5m", date },
    { period: "1m", date },
    { period: "3m", date },
    { period: "15m", date },
  ]);
  expect(scenario.requests.filter((r) => new URL(r.url()).pathname === "/api/bars" && new URL(r.url()).searchParams.get("symbol") === SYMBOL).length).toBe(normalBarsBeforeSwitch);

  await badge(page, 2).locator("[data-jump-live]").click();
  await expect(badge(page, 2)).toBeHidden();
  const latest15m = scenario.market.page({ symbol: SYMBOL, period: "15m" }).current!;
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(latest15m.t));
  await expect(cell(page, 2).locator("[data-compare-row]")).toHaveCount(1);
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "15m")).toBe(true);
});

test("과거 보기 중 차트를 앞 시각으로 스크롤한 뒤 분봉 주기를 바꾸면 그 구간 위치를 유지하고, 일봉은 기준일을 이어 가며 주봉으로 바꾸면 과거 보기를 종료한다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  const expectedDailyT = dailyBars(scenario).at(-1 - 8)!.t;
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  const end5m = lastBarOfDate(scenario, date, "5m");
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(end5m));
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(end5m);

  await scrollTo(page, 2, 12);
  const scrolled5m = (await viewOf(page, 2)).edgeT!;
  expect(scrolled5m).toBeLessThan(end5m);
  const scrolledInterval = barInterval(scrolled5m, "5m");
  const expected1mEdge = scenario.market.jumpPage({ symbol: SYMBOL, period: "1m", date }).bars.filter((b) => b.t < scrolledInterval.end).at(-1)!.t;

  await cell(page, 2).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toContainText(date);
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expected1mEdge);

  await page.keyboard.press("d");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /일$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 2)).toHaveAttribute("aria-label", new RegExp(date));
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(expectedDailyT));
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(expectedDailyT);

  await page.keyboard.press("w");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /주$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toBeHidden();
  const latestWeekly = scenario.market.page({ symbol: SYMBOL, period: "W" }).current!;
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(latestWeekly.t));
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "W")).toBe(true);
});

test("과거 보기 스크롤 전환 뒤 우측 끝으로 돌아와 분봉 주기를 다시 바꾸면 우측 끝 위치를 유지한다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  const end5m = lastBarOfDate(scenario, date, "5m");
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(end5m));
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(end5m);

  await scrollTo(page, 2, 12);
  await cell(page, 2).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const end1m = lastBarOfDate(scenario, date, "1m");
  await scrollTo(page, 2, 0);
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(end1m);

  await page.keyboard.press("2");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /3분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(lastBarOfDate(scenario, date, "3m"));
});

test("과거 보기 중 실패한 분봉 전환 뒤 다른 분봉으로 바꾸면 이전 스크롤 구간이 남지 않고 기준일 끝을 보인다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  const end5m = lastBarOfDate(scenario, date, "5m");
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(end5m));
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(end5m);

  await scrollTo(page, 2, 12);
  const scrolled5m = (await viewOf(page, 2)).edgeT!;
  expect(scrolled5m).toBeLessThan(end5m);

  scenario.on("/api/bars/jump", (req) => {
    const q = new URL(req.url()).searchParams;
    if (q.get("period") === "1m") {
      return { status: 503, body: { code: "kiwoom_unavailable", message: "조회 실패" } };
    }
    return {
      body: scenario.market.jumpPage({
        symbol: q.get("symbol")!,
        period: q.get("period") as Period,
        date: q.get("date")!,
        before: q.has("before") ? Number(q.get("before")) : null,
      }),
    };
  });

  await cell(page, 2).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toContainText(date);

  await page.keyboard.press("2");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /3분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toContainText(date);
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(lastBarOfDate(scenario, date, "3m"));
});

test("5분봉에서 1분봉 첫 페이지 이전 시각으로 스크롤한 뒤 1분봉으로 바꾸면 이전 페이지를 이어 받아 위치를 유지한다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  const page5m = scenario.market.jumpPage({ symbol: SYMBOL, period: "5m", date });
  const page1m = scenario.market.jumpPage({ symbol: SYMBOL, period: "1m", date });
  const first1mT = page1m.bars[0]!.t;
  const morningIndex = page5m.bars.findIndex((b) => formatBarTime(b.t, "D") === date && b.t < first1mT && formatBarTime(b.t, "5m").endsWith("10:00"));
  expect(morningIndex).toBeGreaterThanOrEqual(SHOW);

  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(page5m.bars.at(-1)!.t));
  await scrollTo(page, 2, page5m.bars.length - 1 - morningIndex);
  const scrolled5m = (await viewOf(page, 2)).edgeT!;
  expect(scrolled5m).toBeLessThan(first1mT);

  await cell(page, 2).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toContainText(date);
  const targetInterval = barInterval(scrolled5m, "5m");
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBeLessThan(targetInterval.end);
  expect((await viewOf(page, 2)).edgeT!).toBeGreaterThanOrEqual(targetInterval.start);
});

test("분봉 전환 로딩과 실패 화면 위에서도 과거 보기 칩이 가려지지 않고 클릭으로 실시간 복귀할 수 있다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 2)).toContainText(date);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, date)));
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const held = scenario.hold("/api/bars/jump");
  await cell(page, 2).focus();
  await page.keyboard.press("1");
  await held.received;
  await expect(badge(page, 2)).toHaveAttribute("data-receiving", "");

  const hitDuringLoading = await badge(page, 2).evaluate((chip) => {
    const rect = chip.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && chip.contains(hit);
  });
  expect(hitDuringLoading).toBe(true);

  held.reply({ status: 503, body: { code: "kiwoom_unavailable", message: "조회 실패" } });
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 2)).toBeVisible();

  const hitDuringError = await badge(page, 2).evaluate((chip) => {
    const rect = chip.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && chip.contains(hit);
  });
  expect(hitDuringError).toBe(true);

  await badge(page, 2).locator("[data-jump-live]").click();
  await expect(badge(page, 2)).toBeHidden();
  const latest1m = scenario.market.page({ symbol: SYMBOL, period: "1m" }).current!;
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(latest1m.t));
});

test("과거 보기 중 다른 날짜 점프가 실패해도 뒤이어 분봉 주기를 바꿀 때 유지된 날짜의 위치를 지킨다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const firstDate = dateBack(scenario, 8);
  const failedDate = dateBack(scenario, 9);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, firstDate, "5m")));

  scenario.on("/api/bars/jump", (req) => {
    const q = new URL(req.url()).searchParams;
    if (q.get("date") === failedDate) {
      return { status: 503, body: { code: "kiwoom_unavailable", message: "조회 실패" } };
    }
    return {
      body: scenario.market.jumpPage({
        symbol: q.get("symbol")!,
        period: q.get("period") as Period,
        date: q.get("date")!,
        before: q.has("before") ? Number(q.get("before")) : null,
      }),
    };
  });

  await scrollTo(page, 1, 9);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(toasts(page).filter({ hasText: "받지 못했습니다" })).toBeVisible();
  await expect(badge(page, 2)).toContainText(firstDate);

  await cell(page, 2).focus();
  await page.keyboard.press("5");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /15분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(lastBarOfDate(scenario, firstDate, "15m"));
});

test("캔버스 배치의 창 머리에도 과거 보기 칩이 붙고 클릭으로 실시간 복귀한다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: [DAILY, MINUTE].map((w): LayoutWindow => ({ id: w.id, link: null, kind: "chart", symbol: w.symbol, venue: "combined", period: w.period, chartSettings: settings() })),
    placement: {
      v: 1,
      dock: null,
      canvas: {
        order: ["cell-0", "cell-1"],
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.5, h: 1 },
          "cell-1": { x: 0.5, y: 0, w: 0.5, h: 1 },
        },
      },
    },
    revision: layout.revision + 1,
  });
  await page.addInitScript(() => {
    const raw = window.localStorage.getItem("vally.ui.v1");
    const next = raw ? JSON.parse(raw) : {};
    window.localStorage.setItem("vally.ui.v1", JSON.stringify({ ...next, placementMode: "canvas" }));
  });
  await ready(page);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  const chip = badge(page, 2);
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(date);
  const chartBox = (await chartOf(cell(page, 2)).boundingBox())!;
  const chipBox = (await chip.boundingBox())!;
  expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(chartBox.y + 1);
  await chip.locator("[data-jump-live]").click();
  await expect(chip).toBeHidden();
});

test("첫 페이지 밖 과거 시각 진입, 같은 기준일 더 이른 시각 점프, 과거 모드에서 오늘 특정 시각 복귀가 모두 정확히 이동한다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE, { id: "cell-2", symbol: SYMBOL, period: "1m" }]);
  await ready(page, 3);
  const date = dateBack(scenario, 8);
  await scrollTo(page, 1, 8);
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+KeyG");

  await expect(badge(page, 2)).toContainText(date);
  await expect(badge(page, 3)).toContainText(date);
  const page5m = scenario.market.jumpPage({ symbol: SYMBOL, period: "5m", date });
  const page1m = scenario.market.jumpPage({ symbol: SYMBOL, period: "1m", date });
  const first1mT = page1m.bars[0]!.t;
  const morningIndex = page5m.bars.findIndex((b) => formatBarTime(b.t, "D") === date && b.t < first1mT && formatBarTime(b.t, "5m").endsWith("10:00"));
  expect(morningIndex).toBeGreaterThanOrEqual(SHOW);
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(page5m.bars.at(-1)!.t));
  await expect(chartOf(cell(page, 3))).toHaveAttribute("data-last-bar-t", String(page1m.bars.at(-1)!.t));

  await scrollTo(page, 2, page5m.bars.length - 1 - morningIndex);
  const morning5mT = (await viewOf(page, 2)).edgeT!;
  expect(morning5mT).toBeLessThan(first1mT);
  const morningInterval = barInterval(morning5mT, "5m");

  const jumpCallsBeforeEarlier = jumpCalls(scenario).filter((q) => q.get("period") === "1m").length;
  await cell(page, 2).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(toasts(page).filter({ hasText: new RegExp(`^1분 차트를 ${date} 기준으로 옮겼습니다$`) })).toBeVisible();
  await expect(toasts(page).filter({ hasText: "키움이 주지 않습니다" })).toHaveCount(0);
  await expect.poll(async () => (await viewOf(page, 3)).edgeT).toBeLessThan(morningInterval.end);
  expect((await viewOf(page, 3)).edgeT!).toBeGreaterThanOrEqual(morningInterval.start);
  const earlierCalls = jumpCalls(scenario).filter((q) => q.get("period") === "1m").slice(jumpCallsBeforeEarlier);
  expect(earlierCalls.length).toBeGreaterThan(0);
  expect(earlierCalls.every((q) => q.get("date") === date && q.get("before") !== null)).toBe(true);

  await badge(page, 3).locator("[data-jump-live]").click();
  await expect(badge(page, 3)).toBeHidden();
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");

  await cell(page, 2).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 3)).toContainText(date);
  await expect.poll(async () => (await viewOf(page, 3)).edgeT).toBeLessThan(morningInterval.end);
  expect((await viewOf(page, 3)).edgeT!).toBeGreaterThanOrEqual(morningInterval.start);
  await expect(toasts(page).filter({ hasText: new RegExp(`^1분 차트를 ${date} 기준으로 옮겼습니다$`) })).toBeVisible();
  await expect(toasts(page).filter({ hasText: "키움이 주지 않습니다" })).toHaveCount(0);

  await badge(page, 2).locator("[data-jump-live]").click();
  await expect(badge(page, 2)).toBeHidden();
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const today5mLatest = Number(await chartOf(cell(page, 2)).getAttribute("data-last-bar-t"));
  await scrollTo(page, 2, 4);
  const todayTarget5mT = (await viewOf(page, 2)).edgeT!;
  expect(todayTarget5mT).toBeLessThan(today5mLatest);
  const todayInterval = barInterval(todayTarget5mT, "5m");

  await cell(page, 2).focus();
  await page.keyboard.press("Alt+KeyG");
  await expect(badge(page, 3)).toBeHidden();
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => {
    const edgeT = (await viewOf(page, 3)).edgeT;
    return edgeT !== null && edgeT >= todayInterval.start && edgeT < todayInterval.end;
  }).toBe(true);
});

test("과거 보기 필의 전·다음 거래일 버튼은 모드를 유지한 채 주말을 건너뛰어 이동하고 오늘에 닿으면 즉시 실시간으로 복귀한다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);
  const latest5m = scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!.t;

  await expect(badge(page, 1)).toBeHidden();
  await calTrigger(page, 1).click();
  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await cal.locator('[data-date="2026-11-02"]').click();
  await expect(badge(page, 1)).toContainText("2026-11-02");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-02")));

  await badge(page, 1).locator("[data-jump-prev]").click();
  await expect(badge(page, 1)).toContainText("2026-10-30");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-10-30")));

  await badge(page, 1).locator("[data-jump-next]").click();
  await expect(badge(page, 1)).toContainText("2026-11-02");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-02")));

  await badge(page, 1).locator("[data-jump-date]").click();
  await expect(cal).toBeVisible();
  await cal.locator('[data-date="2026-11-06"]').click();
  await expect(badge(page, 1)).toContainText("2026-11-06");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-06")));

  await badge(page, 1).locator("[data-jump-prev]").click();
  await expect(badge(page, 1)).toContainText("2026-11-05");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-05")));

  await badge(page, 1).locator("[data-jump-next]").click();
  await expect(badge(page, 1)).toContainText("2026-11-06");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-06")));

  await badge(page, 1).locator("[data-jump-next]").click();
  await expect(badge(page, 1)).toBeHidden();
  await expect(toasts(page)).toContainText("오늘이라 실시간으로 돌아왔습니다");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest5m));
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "5m")).toBe(true);
});

test("실시간 분봉과 과거 보기 필의 달력 피커는 주말·미래를 막고 평일 선택·오늘(실시간) 복귀를 지원한다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);
  const latest5m = scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!.t;

  await expect(badge(page, 1)).toBeHidden();
  await expect(calTrigger(page, 1)).toBeVisible();
  await calTrigger(page, 1).click();

  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await expect(cal.getByRole("button", { name: "다음 달", exact: true })).toBeDisabled();
  await expect(cal.locator('[data-date="2026-11-07"]')).toBeDisabled();
  await expect(cal.locator('[data-date="2026-11-08"]')).toBeDisabled();
  await expect(cal.locator('[data-date="2026-11-10"]')).toBeDisabled();
  await expect(cal.locator('[data-date="2026-11-09"]')).toHaveAttribute("data-today", "");

  await cal.locator('[data-date="2026-11-04"]').click();
  await expect(cal).toBeHidden();
  await expect(badge(page, 1)).toContainText("2026-11-04");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-04")));

  await badge(page, 1).locator("[data-jump-date]").click();
  await expect(cal).toBeVisible();
  await expect(cal.locator('[data-date="2026-11-04"]')).toHaveAttribute("data-selected", "");
  await cal.locator('[data-date="2026-11-05"]').click();
  await expect(cal).toBeHidden();
  await expect(badge(page, 1)).toContainText("2026-11-05");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-05")));

  await badge(page, 1).locator("[data-jump-date]").click();
  await expect(cal).toBeVisible();
  await cal.locator("[data-jump-cal-today]").click();
  await expect(cal).toBeHidden();
  await expect(badge(page, 1)).toBeHidden();
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(latest5m));
  await expect.poll(() => scenario.live.subscriptions().some((s) => s.symbol === SYMBOL && s.period === "5m")).toBe(true);
});

test("과거 보기 중 앞 날짜로 스크롤하면 기준일은 고정되고 보이는 날짜를 함께 안내하며 분봉 전환에도 기준일과 스크롤 시각을 유지한다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);

  await calTrigger(page, 1).click();
  await jumpCalendar(page).locator('[data-date="2026-11-05"]').click();
  await expect(badge(page, 1)).toContainText("2026-11-05");

  const page5m = scenario.market.jumpPage({ symbol: SYMBOL, period: "5m", date: "2026-11-05" });
  const prevDayIdx = page5m.bars.findLastIndex((b) => formatBarTime(b.t, "D") === "2026-11-04");
  expect(prevDayIdx).toBeGreaterThanOrEqual(SHOW);
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(page5m.bars.at(-1)!.t));

  await scrollTo(page, 1, page5m.bars.length - 1 - prevDayIdx);
  const scrolled5m = (await viewOf(page, 1)).edgeT!;
  expect(formatBarTime(scrolled5m, "D")).toBe("2026-11-04");
  const scrolledInterval = barInterval(scrolled5m, "5m");

  await expect(badge(page, 1)).toContainText("2026-11-05");
  await expect(badge(page, 1).locator("[data-jump-viewing]")).toHaveText("· 11-04");
  await badge(page, 1).locator("[data-jump-date]").focus();
  await expect(jumpTooltip(page)).toContainText("과거 보기 · 2026-11-05");
  await expect(jumpTooltip(page)).toContainText("화면 오른쪽 끝 · 2026-11-04");

  await cell(page, 1).focus();
  await page.keyboard.press("1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toContainText("2026-11-05");
  await expect(badge(page, 1).locator("[data-jump-viewing]")).toHaveText("· 11-04");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-05", "1m")));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBeLessThan(scrolledInterval.end);
  expect((await viewOf(page, 1)).edgeT!).toBeGreaterThanOrEqual(scrolledInterval.start);

  const scrolled1m = (await viewOf(page, 1)).edgeT!;
  const interval1m = barInterval(scrolled1m, "1m");
  await page.keyboard.press("2");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /3분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toContainText("2026-11-05");
  await expect(badge(page, 1).locator("[data-jump-viewing]")).toHaveText("· 11-04");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-05", "3m")));
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBeLessThan(interval1m.end);
});

test("같은 종목의 분봉 차트가 둘 있을 때 필과 날짜 이동 단축키는 그 차트 한 칸에만 적용된다", async ({ page, scenario }) => {
  seed(scenario, [
    { id: "cell-0", symbol: SYMBOL, period: "5m" },
    { id: "cell-1", symbol: SYMBOL, period: "1m" },
  ]);
  await ready(page, 2);
  const live1mLast = String(scenario.market.page({ symbol: SYMBOL, period: "1m" }).current!.t);

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 1)).toContainText("2026-11-06");
  await expect(badge(page, 2)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", live1mLast);

  await badge(page, 1).locator("[data-jump-prev]").click();
  await expect(badge(page, 1)).toContainText("2026-11-05");
  await expect(badge(page, 2)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", live1mLast);

  await calTrigger(page, 2).click();
  await jumpCalendar(page).locator('[data-date="2026-11-06"]').click();
  await expect(badge(page, 2)).toContainText("2026-11-06");

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 1)).toContainText("2026-11-04");
  await expect(badge(page, 2)).toContainText("2026-11-06");
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-06", "1m")));
});

test("단축키 Alt+←/→, Alt+Shift+G, Alt+End로 과거 보기 진입·전후 거래일 이동·달력 열기·실시간 복귀를 수행한다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);
  const latest5m = String(scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!.t);

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 1)).toContainText("2026-11-06");

  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 1)).toContainText("2026-11-05");

  await page.keyboard.press("Alt+Shift+KeyG");
  await expect(jumpCalendar(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(jumpCalendar(page)).toBeHidden();

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(badge(page, 1)).toContainText("2026-11-06");

  await page.keyboard.press("Alt+ArrowRight");
  await expect(badge(page, 1)).toBeHidden();
  await expect(toasts(page)).toContainText("오늘이라 실시간으로 돌아왔습니다");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", latest5m);

  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 1)).toContainText("2026-11-06");
  await page.keyboard.press("Alt+End");
  await expect(badge(page, 1)).toBeHidden();
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", latest5m);
});

test("단축키 Alt+← 연타 시 첫 점프 응답 전이라도 전전 거래일을 요청한다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);
  const firstJump = scenario.hold((url) => url.pathname === "/api/bars/jump" && url.searchParams.get("date") === "2026-11-06");

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await firstJump.received;
  await expect(badge(page, 1)).toContainText("2026-11-06");
  await expect(badge(page, 1)).toHaveAttribute("data-receiving", "");

  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 1)).toContainText("2026-11-05");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-05")));
  expect(jumpCalls(scenario).map((q) => q.get("date"))).toEqual(["2026-11-06", "2026-11-05"]);
});

test("캔버스 창 머리에 포커스가 있어도 단축키 Alt+←와 Alt+End가 충돌 없이 동작한다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);
  const latest5m = String(scenario.market.page({ symbol: SYMBOL, period: "5m" }).current!.t);

  const header = windowHeaderById(page, "cell-1");
  await header.focus();
  await expect(header).toBeFocused();

  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 1)).toContainText("2026-11-06");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-06")));

  await page.keyboard.press("Alt+End");
  await expect(badge(page, 1)).toBeHidden();
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", latest5m);
});

test("일봉 차트에서 단축키 Alt+←·달력·Alt+→·Alt+End가 정상 이동하고 최신 봉으로 복귀한다", async ({ page, scenario }) => {
  seed(scenario, [DAILY]);
  await ready(page, 1);
  const latestDaily = scenario.market.page({ symbol: SYMBOL, period: "D" }).current!.t;

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe("2026-11-06");

  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe("2026-11-05");

  await page.keyboard.press("Alt+Shift+KeyG");
  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await cal.locator('[data-date="2026-11-04"]').click();
  await expect(cal).toBeHidden();
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe("2026-11-04");

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe("2026-11-05");

  await page.keyboard.press("Alt+End");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latestDaily);
  expect(jumpCalls(scenario)).toEqual([]);
});

test("휴대폰 세로 화면의 과거 보기 필은 종목명을 가리지 않고 44px 터치 영역을 지킨다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await page.setViewportSize(PHONE.viewport);
  await page.goto(`/?screen=stock&code=${SYMBOL}`);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("navigation", { name: "봉 주기" }).locator('[data-period-chip="minute"]').click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");

  const phoneHeader = page.locator("header").filter({ has: page.locator("[data-jump-chip]") });
  const phonePill = phoneHeader.locator("[data-jump-chip]");
  await expect(phonePill).toBeVisible();
  await expect(phonePill).toContainText("2026-11-06");

  const symbolName = phoneHeader.locator("button b").first();
  await expect(symbolName).toBeVisible();
  const nameBox = (await symbolName.boundingBox())!;
  expect(nameBox.width).toBeGreaterThan(20);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});

test("캔버스 최소 폭 차트 창에서 과거 보기 필이 열려도 닫기 버튼이 창 밖으로 넘치지 않는다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: [DAILY, MINUTE].map((w): LayoutWindow => ({ id: w.id, link: null, kind: "chart", symbol: w.symbol, venue: "combined", period: w.period, chartSettings: settings() })),
    placement: {
      v: 1,
      dock: null,
      canvas: {
        order: ["cell-0", "cell-1"],
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.5, h: 1 },
          "cell-1": { x: 0.55, y: 0, w: 0.01, h: 1 },
        },
      },
    },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await ready(page);

  await cell(page, 2).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 2)).toBeVisible();
  await expect(badge(page, 2)).toContainText("2026-11-06");
  await frames(page);

  const frame = page.locator('[data-canvas-window="cell-1"]');
  const surfaceBox = (await frame.locator(".window-surface").boundingBox())!;
  const closeBox = (await frame.locator('.window-action[aria-label$="닫기"]').boundingBox())!;
  const chipBox = (await badge(page, 2).boundingBox())!;

  expect(surfaceBox.width).toBeLessThanOrEqual(285);
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(surfaceBox.x + surfaceBox.width + 0.5);
  expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(surfaceBox.x + surfaceBox.width + 0.5);
});

test("주봉 차트에서 Alt+←와 Alt+→로 봉 단위로 이동하고 최신 봉에 닿으면 실시간 복귀 안내를 보인다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "W" }]);
  await ready(page, 1);
  const weeks = scenario.market.page({ symbol: SYMBOL, period: "W" });
  const allWeeks = weeks.current ? [...weeks.bars, weeks.current] : weeks.bars;
  const latestWeekT = allWeeks.at(-1)!.t;
  const prevWeekT = allWeeks.at(-2)!.t;

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(prevWeekT);

  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latestWeekT);
  await expect(toasts(page)).toContainText("오늘이라 실시간으로 돌아왔습니다");
  expect(jumpCalls(scenario)).toEqual([]);
});

test("휴대폰 세로 화면에서 과거 보기 필로 달력을 열어도 모든 버튼이 44px 터치 영역과 가로 스크롤 없음을 지킨다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await page.setViewportSize(PHONE.viewport);
  await page.goto(`/?screen=stock&code=${SYMBOL}`);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("navigation", { name: "봉 주기" }).locator('[data-period-chip="minute"]').click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");

  const phonePill = page.locator(".chart-jump-chip-phone");
  await expect(phonePill).toBeVisible();
  await phonePill.locator("[data-jump-date]").click();
  await expect(jumpCalendar(page)).toBeVisible();

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);
});

test("280px 최소 캔버스 창에서 비교·미반영 표식이 있는 15분 과거 보기 필도 닫기 버튼이 넘치지 않는다", async ({ page, scenario }) => {
  scenario.on("/api/bars/jump", (request) => {
    const q = new URL(request.url()).searchParams;
    const jump = scenario.market.jumpPage({
      symbol: q.get("symbol")!,
      period: q.get("period") as Period,
      date: q.get("date")!,
      before: q.has("before") ? Number(q.get("before")) : null,
    });
    return { body: { ...jump, unadjustedDays: ["2026-10-28"] } };
  });

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const narrowMinute: Seeded = { id: "cell-1", symbol: SYMBOL, period: "15m", compare: ["000660"] };
  scenario.documents.saveLayout({
    ...layout,
    windows: [DAILY, narrowMinute].map((w): LayoutWindow => ({
      id: w.id,
      link: null,
      kind: "chart",
      symbol: w.symbol,
      venue: "combined",
      period: w.period,
      chartSettings: settings(w.compare),
    })),
    placement: {
      v: 1,
      dock: null,
      canvas: {
        order: ["cell-0", "cell-1"],
        rects: {
          "cell-0": { x: 0, y: 0, w: 0.5, h: 1 },
          "cell-1": { x: 0.55, y: 0, w: 0.01, h: 1 },
        },
      },
    },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await ready(page);

  await cell(page, 2).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 2)).toBeVisible();
  await expect(badge(page, 2)).toContainText("2026-11-06");
  await frames(page);

  const frame = page.locator('[data-canvas-window="cell-1"]');
  const surfaceBox = (await frame.locator(".window-surface").boundingBox())!;
  const closeBox = (await frame.locator('.window-action[aria-label$="닫기"]').boundingBox())!;
  const canvasChipBox = (await badge(page, 2).boundingBox())!;
  expect(surfaceBox.width).toBeLessThanOrEqual(285);
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(surfaceBox.x + surfaceBox.width + 0.5);
  expect(canvasChipBox.x + canvasChipBox.width).toBeLessThanOrEqual(surfaceBox.x + surfaceBox.width + 0.5);
});

test("Alt+← 응답을 기다리는 동안 분봉 주기를 1분으로 바꾸면 새 주기가 과거 11-06 모드를 이어받는다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);
  const held5m = scenario.hold((url) => url.pathname === "/api/bars/jump" && url.searchParams.get("period") === "5m" && url.searchParams.get("date") === "2026-11-06");

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await held5m.received;
  await expect(badge(page, 1)).toContainText("2026-11-06");

  await page.keyboard.press("1");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /1분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(badge(page, 1)).toContainText("2026-11-06");
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-06", "1m")));
});

test("2분할 도킹에서 비활성 칸의 달력 버튼을 눌러 날짜를 고르면 그 칸이 활성화되어 이어지는 Alt+←도 그 칸을 이동한다", async ({ page, scenario }) => {
  seed(scenario, [
    { id: "cell-0", symbol: SYMBOL, period: "5m" },
    { id: "cell-1", symbol: SYMBOL, period: "1m" },
  ]);
  await ready(page, 2);

  await cell(page, 1).focus();
  await calTrigger(page, 2).click();
  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await cal.locator('[data-date="2026-11-06"]').click();
  await expect(cal).toBeHidden();
  await expect(badge(page, 2)).toContainText("2026-11-06");
  await expect(badge(page, 1)).toBeHidden();

  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 2)).toContainText("2026-11-05");
  await expect(badge(page, 1)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-05", "1m")));
});

test("2분할 도킹에서 비활성 칸의 달력 버튼을 키보드 Enter로 활성화해도 그 칸이 선택되어 이어지는 Alt+←도 그 칸을 이동한다", async ({ page, scenario }) => {
  seed(scenario, [
    { id: "cell-0", symbol: SYMBOL, period: "5m" },
    { id: "cell-1", symbol: SYMBOL, period: "1m" },
  ]);
  await ready(page, 2);

  await cell(page, 1).focus();
  await calTrigger(page, 2).focus();
  await page.keyboard.press("Enter");
  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await cal.locator('[data-date="2026-11-06"]').focus();
  await page.keyboard.press("Enter");
  await expect(cal).toBeHidden();
  await expect(badge(page, 2)).toContainText("2026-11-06");
  await expect(badge(page, 1)).toBeHidden();

  await page.keyboard.press("Alt+ArrowLeft");
  await expect(badge(page, 2)).toContainText("2026-11-05");
  await expect(badge(page, 1)).toBeHidden();
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-last-bar-t", String(lastBarOfDate(scenario, "2026-11-05", "1m")));
});

test("분기봉 기본 전체 보기 차트에서 Alt+←와 Alt+→로 앞뒤 분기를 이동하고 최신 분기에 닿으면 실시간 복귀 안내를 보인다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "cell-0", symbol: SYMBOL, period: "Q", visibleBars: null }]);
  await ready(page, 1);
  const quarters = scenario.market.page({ symbol: SYMBOL, period: "Q" });
  const allQuarters = quarters.current ? [...quarters.bars, quarters.current] : quarters.bars;
  const latestQuarterT = allQuarters.at(-1)!.t;
  const prevQuarterT = allQuarters.at(-2)!.t;
  const olderQuarterT = allQuarters.at(-3)!.t;

  await cell(page, 1).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(prevQuarterT);

  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(olderQuarterT);

  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(prevQuarterT);

  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(async () => (await viewOf(page, 1)).edgeT).toBe(latestQuarterT);
  await expect(toasts(page)).toContainText("오늘이라 실시간으로 돌아왔습니다");
  expect(jumpCalls(scenario)).toEqual([]);
});

test("일봉 차트 창 머리에도 달력 트리거가 보이고 날짜를 고르면 그 날로 이동한다", async ({ page, scenario }) => {
  seed(scenario, [DAILY]);
  await ready(page, 1);

  await expect(badge(page, 1)).toBeHidden();
  await expect(calTrigger(page, 1)).toBeVisible();
  await calTrigger(page, 1).click();

  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await cal.locator('[data-date="2026-11-04"]').click();
  await expect(cal).toBeHidden();
  await expect.poll(async () => formatBarTime((await viewOf(page, 1)).edgeT!, "D")).toBe("2026-11-04");
});

test("휴대폰 다른 주기 메뉴의 과거 날짜 선택으로 분봉과 일봉에서 과거 날짜를 열고 44px 터치 영역을 지킨다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await page.setViewportSize(PHONE.viewport);
  await page.goto(`/?screen=stock&code=${SYMBOL}`);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("navigation", { name: "봉 주기" }).locator('[data-period-chip="minute"]').click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");

  const moreBtn = page.getByTestId("phone-chart-more-periods");
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await moreBtn.click();
  const periodMenu = page.getByRole("menu", { name: "다른 주기", exact: true });
  await periodMenu.getByRole("menuitem", { name: "과거 날짜 선택", exact: true }).click();
  const cal = jumpCalendar(page);
  await expect(cal).toBeVisible();
  await cal.locator('[data-date="2026-11-05"]').click();
  await expect(cal).toBeHidden();

  const phonePill = page.locator(".chart-jump-chip-phone");
  await expect(phonePill).toBeVisible();
  await expect(phonePill).toContainText("2026-11-05");
  await expect(phonePill).toContainText("목");
  await moreBtn.click();
  await expect(periodMenu.getByRole("menuitem", { name: "과거 날짜 선택", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await phonePill.locator("[data-jump-live]").click();
  await expect(phonePill).toBeHidden();

  await page.getByRole("navigation", { name: "봉 주기" }).getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /일$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await moreBtn.click();
  await expect(periodMenu.getByRole("menuitem", { name: "과거 날짜 선택", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expectTouchTargets(page);

  await page.getByRole("navigation", { name: "봉 주기" }).getByRole("button", { name: "주", exact: true }).click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /주$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await moreBtn.click();
  await expect(periodMenu.getByRole("menuitem", { name: "과거 날짜 선택", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("일봉의 봉을 왼쪽 단추로 누르면 분봉 차트가 그대로이고, 우클릭 메뉴로 가면 일봉에 그 날이 표시된다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE]);
  await ready(page);
  const back = 20;
  const date = dateBack(scenario, back);
  const before = await viewOf(page, 2);
  const point = await pointOnBar(page, 1, dailyBars(scenario).at(-1 - back)!.t);
  await page.mouse.click(point.x, point.y);
  await frames(page);
  expect(jumpCalls(scenario)).toHaveLength(0);
  await expect(badge(page, 2)).toHaveCount(0);
  expect((await viewOf(page, 2)).edgeT).toBe(before.edgeT);

  await page.mouse.click(point.x, point.y, { button: "right" });
  await page.getByRole("menuitem", { name: /차트에서 보기/ }).click();
  await expect(badge(page, 2)).toBeVisible();
  await expect.poll(async () => (await viewOf(page, 2)).edgeT).toBe(lastBarOfDate(scenario, date));
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-shown-day", date);
});

test("분봉의 봉을 누르면 일봉도 다른 분봉도 움직이지 않는다", async ({ page, scenario }) => {
  seed(scenario, [DAILY, MINUTE, { id: "cell-2", symbol: SYMBOL, period: "1m" }]);
  await ready(page, 3);
  const point = await pointOnBar(page, 2, scenario.market.page({ symbol: SYMBOL, period: "5m" }).bars.at(-20)!.t);
  await page.mouse.click(point.x, point.y);
  await frames(page);
  expect(jumpCalls(scenario)).toHaveLength(0);
  for (const n of [1, 2, 3]) await expect(badge(page, n)).toHaveCount(0);
});
