import type { Page } from "@playwright/test";
import type { Logical, UTCTimestamp } from "lightweight-charts";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { formatBarTime, fromChartTime, toChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { type Scenario, cell, chartOf, DEFAULT_LAYOUT_ID, expect, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const SHOW = 50;
const SYMBOL = "005930";

interface Seeded {
  id: string;
  symbol: string;
  period: Period;
}

function seed(scenario: Scenario, shown: Seeded[]) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const groups = shown.map((w, i) => ({ kind: "group", id: `g${i + 1}`, tabs: [w.id], active: w.id }));
  const stack = (nodes: object[]): object => (nodes.length === 1 ? nodes[0]! : { kind: "split", dir: "column", ratio: 1 / nodes.length, first: nodes[0], second: stack(nodes.slice(1)) });
  const root = groups.length === 1 ? groups[0] : { kind: "split", dir: "row", ratio: 0.5, first: groups[0], second: stack(groups.slice(1)) };
  scenario.documents.saveLayout({
    ...layout,
    windows: shown.map((w): LayoutWindow => ({
      id: w.id,
      link: null,
      kind: "chart",
      symbol: w.symbol,
      venue: "combined",
      period: w.period,
      chartSettings: { v: 2, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: SHOW },
    })),
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
}

const DAILY: Seeded = { id: "cell-0", symbol: SYMBOL, period: "D" };
const MINUTE: Seeded = { id: "cell-0", symbol: SYMBOL, period: "5m" };
const WEEKLY: Seeded = { id: "cell-0", symbol: SYMBOL, period: "W" };
const MONTHLY: Seeded = { id: "cell-1", symbol: SYMBOL, period: "M" };

const badge = (page: Page, n: number) => page.locator(".dock-group, .window-frame").filter({ has: cell(page, n) }).locator("[data-jump-chip]");

async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function ready(page: Page, charts = 1) {
  await page.goto("/chart");
  for (let n = 1; n <= charts; n++) await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => window.chartProbes?.length ?? 0)).toBeGreaterThanOrEqual(charts);
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}

function barsOf(scenario: Scenario, period: Period): Bar[] {
  const page = scenario.market.page({ symbol: SYMBOL, period });
  return page.current ? [...page.bars, page.current] : page.bars;
}

async function edgeTimeOf(page: Page, n: number): Promise<number | null> {
  const edge = await page.evaluate(({ n }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const count = Number(probe.chart.chartElement().closest("section")?.querySelector("[data-bar-count]")?.getAttribute("data-bar-count"));
    const range = probe.chart.timeScale().getVisibleLogicalRange();
    if (!range) throw new Error("보이는 범위가 없습니다");
    const edgeIndex = Math.min(Math.round(range.to), count - 1);
    const x = probe.chart.timeScale().logicalToCoordinate(edgeIndex as Logical);
    const time = x === null ? null : probe.chart.timeScale().coordinateToTime(x);
    return typeof time === "number" ? time : null;
  }, { n });
  return edge === null ? null : fromChartTime(edge as UTCTimestamp);
}

async function pointOnBar(page: Page, n: number, t: number) {
  return page.evaluate(({ n, time }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    const x = probe?.chart.timeScale().timeToCoordinate(time);
    const box = probe?.chart.chartElement().getBoundingClientRect();
    if (!probe || x === null || x === undefined || !box) throw new Error("가리킬 봉이 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.4 };
  }, { n, time: toChartTime(t) });
}

async function pointInRightMargin(page: Page, n: number) {
  return page.evaluate(({ n }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const count = Number(probe.chart.chartElement().closest("section")?.querySelector("[data-bar-count]")?.getAttribute("data-bar-count"));
    const range = probe.chart.timeScale().getVisibleLogicalRange();
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (!range) throw new Error("보이는 범위가 없습니다");
    const targetLogical = Math.max(count + 1, Math.min(count + 2, Math.floor(range.to) - 1));
    const x = probe.chart.timeScale().logicalToCoordinate(targetLogical as Logical);
    if (x === null) throw new Error("오른쪽 여백 좌표를 찾을 수 없습니다");
    return { x: box.x + x, y: box.y + box.height * 0.4 };
  }, { n });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-11-09T10:00:00+09:00"));
  await page.addInitScript(installChartProbe);
});

test("일봉 과거 봉을 우클릭하면 날짜 라벨 항목이 노출되고 클릭 시 그 날 시점 차단에 진입한다", async ({ page, scenario }) => {
  seed(scenario, [DAILY]);
  await ready(page, 1);

  const allBars = barsOf(scenario, "D");
  const target = allBars.at(-11)!;
  const targetDate = formatBarTime(target.t, "D");
  const point = await pointOnBar(page, 1, target.t);
  await page.mouse.click(point.x, point.y, { button: "right" });

  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitem", { name: `이 날로 과거 보기 · ${targetDate}`, exact: true });
  await expect(item).toBeVisible();
  await expect(item).toBeEnabled();

  await item.click();
  await expect(menu).toBeHidden();
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(target.t));
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-bar-count", String(allBars.length - 10));
  await expect(badge(page, 1)).toBeVisible();
  await expect(badge(page, 1)).toContainText(targetDate);
  await expect(badge(page, 1)).toHaveAttribute("aria-label", new RegExp(targetDate));
  await expect.poll(() => edgeTimeOf(page, 1)).toBe(target.t);
});

test("일봉 오른쪽 빈 여백을 우클릭하면 과거 보기 항목이 표시되지 않는다", async ({ page, scenario }) => {
  seed(scenario, [DAILY]);
  await ready(page, 1);

  const point = await pointInRightMargin(page, 1);
  await page.mouse.click(point.x, point.y, { button: "right" });

  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /이 가격에 수평선/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "축 자동 맞춤", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: /^이 날로 과거 보기/ })).toHaveCount(0);
});

test("일봉 오늘 봉을 우클릭하면 과거 보기 항목이 비활성화된다", async ({ page, scenario }) => {
  seed(scenario, [DAILY]);
  await ready(page, 1);

  const todayBar = barsOf(scenario, "D").at(-1)!;
  const todayDate = formatBarTime(todayBar.t, "D");
  expect(todayDate).toBe("2026-11-09");
  const point = await pointOnBar(page, 1, todayBar.t);
  await page.mouse.click(point.x, point.y, { button: "right" });

  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitem", { name: `이 날로 과거 보기 · ${todayDate}`, exact: true });
  await expect(item).toBeVisible();
  await expect(item).toBeDisabled();
  await expect(item).toContainText("오늘 봉");
});

test("분봉 과거 봉을 우클릭하면 날짜 라벨 항목이 노출되고 클릭 시 그 날 과거 보기에 진입한다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);

  const target = barsOf(scenario, "5m").findLast((b) => formatBarTime(b.t, "D") < "2026-11-09")!;
  const targetDate = formatBarTime(target.t, "D");
  const point = await pointOnBar(page, 1, target.t);
  await page.mouse.click(point.x, point.y, { button: "right" });

  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitem", { name: `이 날로 과거 보기 · ${targetDate}`, exact: true });
  await expect(item).toBeVisible();
  await expect(item).toBeEnabled();

  await item.click();
  await expect(menu).toBeHidden();
  const expectedLast = scenario.market.jumpPage({ symbol: SYMBOL, period: "5m", date: targetDate }).bars.at(-1)!.t;
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-last-bar-t", String(expectedLast));
  await expect(badge(page, 1)).toBeVisible();
  await expect(badge(page, 1)).toContainText(targetDate);
  await expect(badge(page, 1)).toHaveAttribute("aria-label", new RegExp(targetDate));
  await expect.poll(() => edgeTimeOf(page, 1)).toBe(expectedLast);
});

test("분봉 오늘 날짜 봉 우클릭은 비활성화되고 오른쪽 빈 여백 우클릭은 항목을 표시하지 않는다", async ({ page, scenario }) => {
  seed(scenario, [MINUTE]);
  await ready(page, 1);

  const todayBar = barsOf(scenario, "5m").find((b) => formatBarTime(b.t, "D") === "2026-11-09")!;
  const todayPoint = await pointOnBar(page, 1, todayBar.t);
  await page.mouse.click(todayPoint.x, todayPoint.y, { button: "right" });

  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitem", { name: "이 날로 과거 보기 · 2026-11-09", exact: true });
  await expect(item).toBeVisible();
  await expect(item).toBeDisabled();
  await expect(item).toContainText("오늘 봉");

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  const marginPoint = await pointInRightMargin(page, 1);
  await page.mouse.click(marginPoint.x, marginPoint.y, { button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /이 가격에 수평선/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "축 자동 맞춤", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: /^이 날로 과거 보기/ })).toHaveCount(0);
});

test("주봉·월봉 차트에서 봉을 우클릭하면 과거 보기 항목이 표시되지 않는다", async ({ page, scenario }) => {
  seed(scenario, [WEEKLY, MONTHLY]);
  await ready(page, 2);

  const cases: readonly { cellIndex: number; period: Period }[] = [
    { cellIndex: 1, period: "W" },
    { cellIndex: 2, period: "M" },
  ];

  for (const entry of cases) {
    const target = barsOf(scenario, entry.period).at(-6)!;
    const point = await pointOnBar(page, entry.cellIndex, target.t);
    await page.mouse.click(point.x, point.y, { button: "right" });

    const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /이 가격에 수평선/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "축 자동 맞춤", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: /^이 날로 과거 보기/ })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
});
