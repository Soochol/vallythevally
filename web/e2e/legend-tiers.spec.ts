import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import {
  type ChartSettings,
  SAVED_CHART_BASE_SETTINGS,
  extractPeriodSettings,
  type PeriodSettingsMap,
  serializeChartSettingsBundle,
} from "../src/chart/settings";
import { toChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, expect, pickChartPeriod, saveChartShare, type Scenario, test } from "./harness";
import { chartPriceRow, chartSymbol } from "./chart-head";
import { installLegendSourceProbe } from "./legend-source-probe";
import { openSettingsFromLegend, closeGear, detailRegion, legendCard } from "./indicator-ui";

test.use({ clockStart: "20261109100000" });

const MA_PERIODS = [5, 10, 20, 60, 120, 200, 240];
const COLORS = ["ind-1", "ind-2", "ind-3", "ind-4", "ind-5"] as const;

function movingAverages(count: number): ChartSettings["indicators"] {
  return MA_PERIODS.slice(0, count).map((period, i) => ({
    id: `ma${period}`,
    spec: { kind: "ma", method: "sma", period },
    panel: "price",
    visible: true,
    style: { colors: [COLORS[i % COLORS.length]!], width: 1 },
  }));
}

function chartWindow(id: string, settings: Partial<ChartSettings>, period: Period = "D"): LayoutWindow {
  return { id, kind: "chart", link: null, symbol: "005930", venue: "combined", period, chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 40, ...settings, indicators: [...SAVED_CHART_BASE_SETTINGS.indicators.filter((i) => i.panel !== "price"), ...(settings.indicators ?? [])] } };
}

type DockNode = object;

function evenSplit(nodes: DockNode[], dir: "row" | "column"): DockNode {
  const [first, ...rest] = nodes;
  if (!first) throw new Error("나눌 칸이 없습니다");
  return rest.length === 0 ? first : { kind: "split", dir, ratio: 1 / nodes.length, first, second: evenSplit(rest, dir) };
}

function gridPlacement(rows: string[][]) {
  const lines = rows.map((ids) => evenSplit(ids.map((id) => ({ kind: "group", id: `g-${id}`, tabs: [id], active: id })), "row"));
  return { v: 1, dock: { root: evenSplit(lines, "column"), floats: [] }, canvas: null };
}

function seedCharts(scenario: Scenario, windows: LayoutWindow[], options: { keepOthers?: boolean; rows?: string[][] } = {}) {
  const layout = scenario.documents.layout();
  const others = options.keepOthers ? layout.windows.filter((window) => window.kind !== "chart") : [];
  const placement = options.rows ? gridPlacement(options.rows) : {};
  scenario.documents.saveLayout({ ...layout, windows: [...windows, ...others], placement, revision: layout.revision + 1 });
}

async function frames(page: Page, count = 12) {
  await page.evaluate(async (count) => {
    await document.fonts.ready;
    for (let i = 0; i < count; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, count);
}

async function ready(page: Page, n = 1) {
  await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page, n))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(page.locator("[data-legend-tier]").nth(n - 1)).toHaveAttribute("data-legend-tier", /^(compact|minimal)$/);
  await frames(page, 24);
}

interface Rect { x: number; y: number; right: number; bottom: number; width: number; height: number }
interface Measured {
  tier: string | undefined;
  density: string | undefined;
  chart: Rect;
  paneHeight: number;
  axisWidth: number;
  topMargin: number;
  bottomMargin: number;
  legend: Rect;
  legendTexts: Rect[];
  topBarY: number | null;
}

async function measure(page: Page, n = 1): Promise<Measured> {
  return page.evaluate((n) => {
    const probe = window.chartProbes.find(({ chart }) => chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const chart = probe.chart;
    const main = window.chartProbe?.chart === chart ? window.chartProbe.main : probe.main;
    const body = chart.chartElement().parentElement;
    const host = chart.chartElement().closest<HTMLElement>("[data-legend-tier]");
    const legend = body?.querySelector(".chart-legend");
    if (!body || !host || !legend) throw new Error("범례가 없습니다");
    const rect = (r: DOMRectReadOnly) => ({ x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
    const texts: Rect[] = [];
    const walker = document.createTreeWalker(legend, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent?.trim() || !(node.parentElement instanceof HTMLElement) || node.parentElement.closest("svg")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) texts.push(rect(r));
    }
    const range = chart.timeScale().getVisibleLogicalRange();
    let topBarY: number | null = null;
    if (range) {
      for (let index = Math.ceil(range.from); index <= Math.floor(range.to); index++) {
        const item = main.dataByIndex(index) as { high?: number } | null;
        const y = item?.high === undefined ? null : main.priceToCoordinate(item.high);
        if (y !== null && (topBarY === null || y < topBarY)) topBarY = y;
      }
    }
    const margins = chart.priceScale("right").options().scaleMargins;
    const chartBox = chart.chartElement().getBoundingClientRect();
    return {
      tier: host.dataset.legendTier,
      density: host.dataset.legendDensity,
      chart: rect(chartBox),
      paneHeight: chart.panes()[0]?.getHeight() ?? 0,
      axisWidth: chart.priceScale("right").width(),
      topMargin: margins?.top ?? 0,
      bottomMargin: margins?.bottom ?? 0,
      legend: rect(legend.getBoundingClientRect()),
      legendTexts: texts,
      topBarY,
    };
  }, n);
}

const stable = async (page: Page, n = 1) => {
  let last = "";
  let same = 0;
  await expect.poll(async () => {
    const now = JSON.stringify(await measure(page, n));
    same = now === last ? same + 1 : 0;
    last = now;
    return same;
  }).toBeGreaterThanOrEqual(3);
  return measure(page, n);
};

test("1440px 한 칸에 지표 일곱 개를 띄우고 접거나 펼쳐도 가격 패널 위 여백이 시·고·저·종 줄에만 맞춰 고정되고 봉 세로 위치가 밀리지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", { indicators: movingAverages(7) })]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);
  await expect(page.locator("[data-legend-tier]").first()).toHaveAttribute("data-legend-tier", "compact");
  const pill = cell(page).getByRole("button", { name: /^지표 7/ });
  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute("aria-expanded", "true");
  const expanded = await stable(page);
  expect(expanded.tier).toBe("compact");
  expect(expanded.topMargin).toBeLessThan(0.25);
  expect(expanded.topBarY).not.toBeNull();
  const expandedLegendBottom = expanded.legend.bottom - expanded.chart.y;
  expect(expandedLegendBottom).toBeGreaterThan(expanded.topMargin * expanded.paneHeight);

  await pill.click();
  await expect(pill).toHaveAttribute("aria-expanded", "false");
  const folded = await stable(page);
  expect(folded.legend.height).toBeLessThan(expanded.legend.height);
  expect(folded.topMargin).toBe(expanded.topMargin);
  expect(folded.topBarY).toBe(expanded.topBarY);

  await pill.click();
  await expect(pill).toHaveAttribute("aria-expanded", "true");
  const reopened = await stable(page);
  expect(reopened.legend.height).toBeCloseTo(expanded.legend.height, 1);
  expect(reopened.topMargin).toBe(expanded.topMargin);
  expect(reopened.topBarY).toBe(expanded.topBarY);
});

test("여덟 칸에서는 범례가 가격 패널의 30%를 넘지 않고 날짜 글자가 가격축 위로 넘치지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  const ids = Array.from({ length: 8 }, (_, i) => `cell-${i}`);
  seedCharts(scenario, ids.map((id) => chartWindow(id, { indicators: movingAverages(5) })), { rows: [ids.slice(0, 4), ids.slice(4)] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  for (let n = 1; n <= 8; n++) await ready(page, n);
  await expect(page.locator("[data-legend-tier]").first()).toHaveAttribute("data-legend-tier", "minimal");
  const measured = await stable(page, 1);
  expect(measured.chart.width).toBeLessThan(340);
  expect(measured.tier).toBe("minimal");
  expect(measured.legend.height).toBeLessThanOrEqual(measured.paneHeight * 0.3);
  const plotRight = measured.chart.right - measured.axisWidth;
  for (const text of measured.legendTexts) expect(text.right).toBeLessThanOrEqual(plotRight + 0.5);
});

test("폭 280px 칸의 범례는 한 줄과 지표 알약이고 알약을 누르면 지표 값이 펼쳐진다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", {
    indicators: [
      { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
      { id: "ema10", spec: { kind: "ma", method: "ema", period: 10 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
      { id: "bb20", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style: { colors: ["ind-3", "ind-3", "ind-3"], width: 1 } },
      { id: "ichi", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: ["ind-1", "ind-2", "ind-3", "ind-4", "ind-5"], width: 1 } },
    ],
  })], { keepOthers: true });
  saveChartShare(scenario, 0.22);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);
  const pill = cell(page).getByRole("button", { name: /^지표 4/ });
  await expect(page.locator("[data-legend-tier]").first()).toHaveAttribute("data-legend-tier", "minimal");
  await expect(pill).toBeVisible();
  const measured = await stable(page);
  expect(measured.chart.width).toBeGreaterThan(265);
  expect(measured.chart.width).toBeLessThan(295);
  expect(measured.tier).toBe("minimal");
  const rows = cell(page).locator(".chart-legend [data-indicator-row]:visible");
  await expect(pill).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(0);
  await expect(chartSymbol(page)).toBeVisible();
  await pill.click();
  await page.mouse.move(0, 0);
  await expect(pill).toHaveAttribute("aria-expanded", "true");
  await expect(rows).toHaveCount(4);
  await expect(rows.first().locator(":scope > span.font-medium")).not.toBeEmpty();
});

test("십자선을 열 번 움직여도 범례 단계와 가격 패널 위 여백이 바뀌지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", { indicators: movingAverages(7) })]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);
  const before = await stable(page);
  await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("[data-chart-overlay-host]");
    if (!host) throw new Error("차트 칸이 없습니다");
    const mutations: string[] = [];
    new MutationObserver((records) => { for (const record of records) mutations.push(record.attributeName ?? ""); }).observe(host, { attributes: true, attributeFilter: ["data-legend-tier", "data-legend-density", "style"] });
    (window as unknown as { legendMutations: string[] }).legendMutations = mutations;
  });
  const box = before.chart;
  for (let i = 0; i < 10; i++) {
    await page.mouse.move(box.x + box.width * (0.2 + i * 0.06), box.y + box.height * 0.5);
    await frames(page, 2);
    const during = await measure(page);
    expect(during.tier).toBe(before.tier);
    expect(during.density).toBe(before.density);
    expect(during.topMargin).toBe(before.topMargin);
  }
  expect(await page.evaluate(() => (window as unknown as { legendMutations: string[] }).legendMutations)).toEqual([]);
});

async function extremeLabel(page: Page, n = 1) {
  const tag = cell(page, n).locator('.chart-extreme[data-extreme="high"]');
  const labelEl = tag.locator("> span");
  await expect(labelEl).toBeVisible();
  const dot = await tag.locator("> i").boundingBox();
  const label = await labelEl.boundingBox();
  if (!dot || !label) throw new Error("최고 꼬리표가 없습니다");
  return { dot, label };
}

function isApart(box: { x: number; y: number; width: number; height: number }, texts: readonly Rect[]): boolean {
  return texts.every((text) => box.x + box.width <= text.x || text.right <= box.x || box.y + box.height <= text.y || text.bottom <= box.y);
}

test("화면 내 최고 글자는 범례 글자와 겹치지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  const source: BarsPage = scenario.market.page({ symbol: "005930", venue: "combined", period: "D", limit: 500 });
  const peak = source.bars.length - 38;
  const bars = source.bars.map((bar, i) => (i === peak ? { ...bar, h: Math.round(bar.h * 1.35) } : bar));
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930", () => ({ body: { ...source, bars } }));
  seedCharts(scenario, [chartWindow("cell-0", {
    indicators: [
      ...movingAverages(6),
      { id: "ma240", spec: { kind: "ma", method: "ema", period: 240 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
    ],
    showExtremes: true,
  })]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);
  await expect(cell(page).locator('.chart-legend [data-indicator-row="ma240"] > span.font-medium')).not.toBeEmpty();
  const measured = await stable(page);
  const { dot, label } = await extremeLabel(page);
  expect(dot.x + dot.width / 2).toBeLessThan(measured.legend.right);
  expect(isApart(label, measured.legendTexts)).toBe(true);
  expect(label.y).toBeGreaterThanOrEqual(measured.chart.y + 8 - 0.5);
  expect(measured.topBarY).not.toBeNull();
  expect(await page.evaluate((time) => window.chartProbe.chart.timeScale().timeToCoordinate(time) !== null, toChartTime(source.bars[peak]!.t))).toBe(true);
});

test("범례 값이 숨은 동안 최고 글자는 화살표 바로 위에 있고 값이 보이면 겹치지 않게 비켜난다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  const source: BarsPage = scenario.market.page({ symbol: "005930", venue: "combined", period: "D", limit: 500 });
  const peak = source.bars.length - 80;
  const bars = source.bars.map((bar, i) => (i === peak ? { ...bar, h: Math.round(bar.h * 2) } : bar));
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930", () => ({ body: { ...source, bars } }));
  seedCharts(scenario, [chartWindow("cell-0", { indicators: movingAverages(6), showExtremes: true, visibleBars: 120 })]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);
  await page.mouse.move(1, 1);
  const chart = (await stable(page)).chart;
  const offset = async () => {
    const { dot, label } = await extremeLabel(page);
    return Math.abs(label.x + label.width / 2 - dot.x - dot.width / 2);
  };
  await expect.poll(offset).toBeLessThanOrEqual(1);

  await page.mouse.move(chart.x + chart.width / 2, chart.y + chart.height / 2);
  await expect.poll(offset).toBeGreaterThan(20);
  const { label } = await extremeLabel(page);
  expect(isApart(label, (await stable(page)).legendTexts)).toBe(true);
});

test("지표 계산이 늦게 도착하거나 접혔다가 다시 펼쳐져 범례가 커져도 화면 내 최고 꼬리표는 범례를 다시 피한다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  await installLegendSourceProbe(page, true);
  const source: BarsPage = scenario.market.page({ symbol: "005930", venue: "combined", period: "D", limit: 500 });
  const peak = source.bars.length - 38;
  const bars = source.bars.map((bar, i) => (i === peak ? { ...bar, h: Math.round(bar.h * 1.35) } : bar));
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930", () => ({ body: { ...source, bars } }));
  seedCharts(scenario, [chartWindow("cell-0", {
    indicators: [
      ...movingAverages(6),
      { id: "ma240", spec: { kind: "ma", method: "ema", period: 240 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
    ],
    showExtremes: true,
  })]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);
  await expect(cell(page).locator('[data-indicator-row="ma240"] > span.font-medium')).toBeEmpty();
  await expect.poll(() => page.evaluate(() => window.legendSources.pendingWorkers.length)).toBeGreaterThan(0);

  await cell(page).hover({ position: { x: 600, y: 400 } });
  const beforeValues = await stable(page);
  const beforeRowBox = (await cell(page).locator('[data-indicator-row="ma240"]').boundingBox())!;
  const beforeExtreme = await extremeLabel(page);
  expect(isApart(beforeExtreme.label, beforeValues.legendTexts)).toBe(true);

  await page.evaluate(() => { window.legendSources.holdWorkers = false; window.legendSources.pendingWorkers.splice(0).forEach((send) => send()); });
  await expect(cell(page).locator('[data-indicator-row="ma240"] > span.font-medium')).not.toBeEmpty();

  const expanded = await stable(page);
  const afterRowBox = (await cell(page).locator('[data-indicator-row="ma240"]').boundingBox())!;
  expect(afterRowBox.width).toBeGreaterThan(beforeRowBox.width);
  const afterValues = await extremeLabel(page);
  expect(isApart(afterValues.label, expanded.legendTexts)).toBe(true);

  const pill = cell(page).getByRole("button", { name: /^지표 7/ });
  await pill.click();
  await expect(pill).toHaveAttribute("aria-expanded", "false");
  const folded = await stable(page);
  expect(folded.legend.height).toBeLessThan(expanded.legend.height);
  const afterFold = await extremeLabel(page);
  expect(isApart(afterFold.label, folded.legendTexts)).toBe(true);

  await pill.click();
  await expect(pill).toHaveAttribute("aria-expanded", "true");
  const reopened = await stable(page);
  expect(reopened.legend.height).toBeGreaterThan(folded.legend.height);
  const afterReopen = await extremeLabel(page);
  expect(isApart(afterReopen.label, reopened.legendTexts)).toBe(true);
});

test("바로가기 모드의 칩은 차트 창 머리에 고정되고 캔버스·범례를 밀지 않으며 접기·호버에도 위치가 고정된다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", { visibleBars: 50 }, "D"), chartWindow("cell-1", { visibleBars: 50, indicators: movingAverages(4) }, "5m")], { rows: [["cell-0", "cell-1"]] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-11-09T10:00:00+09:00"));
  await page.goto("/chart");
  await ready(page, 1);
  await ready(page, 2);

  const pane = cell(page, 2);
  const legendBoxBeforeJump = (await pane.locator(".chart-legend").boundingBox())!;

  await page.evaluate(() => {
    const probe = window.chartProbes.find(({ chart }) => chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    const count = Number(probe?.chart.chartElement().closest("section")?.querySelector("[data-bar-count]")?.getAttribute("data-bar-count"));
    const last = count - 1 - 8;
    probe?.chart.timeScale().setVisibleLogicalRange({ from: last - 49, to: last });
  });
  await frames(page, 4);
  const daily = scenario.market.page({ symbol: "005930", period: "D" });
  const clicked = (daily.current ? [...daily.bars, daily.current] : daily.bars).at(-21);
  if (!clicked) throw new Error("가리킬 일봉이 없습니다");
  const target = await page.evaluate((time) => {
    const probe = window.chartProbes.find(({ chart }) => chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    const x = probe?.chart.timeScale().timeToCoordinate(time);
    const box = probe?.chart.chartElement().getBoundingClientRect();
    if (!probe || x === null || x === undefined || !box) throw new Error("가리킬 봉이 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.4 };
  }, toChartTime(clicked.t));
  await page.mouse.click(target.x, target.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: /^분봉차트에서 보기 · / }).click();

  const badge = page.locator("[data-canvas-window]").filter({ has: pane }).locator("[data-jump-chip]");
  await expect(badge).toBeVisible();
  await expect(badge).toContainText(/\d{4}-\d{2}-\d{2}/);
  await expect(pane.locator("[data-jump-chip]")).toHaveCount(0);
  await frames(page, 8);

  const measured = await measure(page, 2);
  const badgeBoxBefore = (await badge.boundingBox())!;
  const legendBoxAfterJump = (await pane.locator(".chart-legend").boundingBox())!;
  expect(Math.abs(legendBoxAfterJump.y - legendBoxBeforeJump.y)).toBeLessThanOrEqual(0.5);
  expect(badgeBoxBefore.y + badgeBoxBefore.height).toBeLessThanOrEqual(measured.chart.y + 1);

  const foldPill = pane.getByRole("button", { name: /^지표 4/ });
  await expect(foldPill).toHaveAttribute("aria-expanded", "true");
  await foldPill.click();
  await expect(foldPill).toHaveAttribute("aria-expanded", "false");
  await frames(page, 6);

  const badgeBoxFolded = (await badge.boundingBox())!;
  expect(Math.abs(badgeBoxFolded.x - badgeBoxBefore.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(badgeBoxFolded.y - badgeBoxBefore.y)).toBeLessThanOrEqual(0.5);

  await foldPill.click();
  await expect(foldPill).toHaveAttribute("aria-expanded", "true");
  await frames(page, 6);

  const badgeBoxAfter = (await badge.boundingBox())!;
  expect(Math.abs(badgeBoxAfter.x - badgeBoxBefore.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(badgeBoxAfter.y - badgeBoxBefore.y)).toBeLessThanOrEqual(0.5);

  const plotWidth = measured.chart.width - measured.axisWidth;
  for (const ratio of [0.2, 0.45, 0.7, 0.85]) {
    await page.mouse.move(measured.chart.x + plotWidth * ratio, measured.chart.y + measured.chart.height * 0.5);
    await frames(page, 2);
    const hoveredBox = (await badge.boundingBox())!;
    expect(Math.abs(hoveredBox.x - badgeBoxBefore.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(hoveredBox.y - badgeBoxBefore.y)).toBeLessThanOrEqual(0.5);
  }

  await badge.locator("[data-jump-live]").click();
  await expect(badge).toBeHidden();
});

test("390px 휴대폰에서 지표 넷을 띄워도 봉이 보이는 가격 패널이 범례 높이의 두 배 이상이다", async ({ page }) => {
  await page.addInitScript(installChartProbe);
  await page.addInitScript((indicators) => {
    localStorage.setItem(
      "vally.phone.state",
      JSON.stringify({
        symbol: "005930",
        period: "D",
        lastMinute: "5m",
        priceAlerts: [],
        chartSettings: { v: 2, style: "candle", scale: "normal", compare: [], indicators, panels: [] },
      }),
    );
  }, movingAverages(4));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=stock&code=005930");
  await ready(page);
  const measured = await stable(page);
  expect(measured.tier).toBe("minimal");
  const legendBarBox = (await page.getByTestId("phone-chart-legend-bar").boundingBox())!;
  const visible = measured.paneHeight * (1 - measured.topMargin - measured.bottomMargin);
  expect(visible).toBeGreaterThanOrEqual(legendBarBox.height * 2);
  await expect(page.getByTestId("phone-stock-indicator-btn")).toContainText("4");
});

test("일봉과 분봉 차트 범례가 동일한 1줄 헤더로 통일되고 시고저종이 항상 보이며 량은 표시되지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", { indicators: movingAverages(2) }, "D"), chartWindow("cell-1", { indicators: movingAverages(2) }, "5m")], { rows: [["cell-0", "cell-1"]] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page, 1);
  await ready(page, 2);
  for (const n of [1, 2]) {
    const current = cell(page, n);
    await expect(page.locator("[data-legend-tier]").nth(n - 1)).toHaveAttribute("data-legend-tier", "compact");
    await expect(chartPriceRow(page, n)).toBeVisible();
    const ohlc = current.locator("[data-ohlc]");
    await expect(ohlc).toBeVisible();
    await expect(ohlc.locator(":scope > span")).toHaveCount(4);
    await expect(ohlc).toContainText(/시.+고.+저.+종/);
    await expect(ohlc).not.toContainText("량");
    await expect(current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="ma5"]')).toBeVisible();
  }
});

test("지표 4개는 기본 펼침으로 시작하고 버튼 1클릭으로 접고 다시 펼치며 접힌 상태에서 호버로 열리지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", {
    indicators: [
      ...movingAverages(2),
      { id: "ma20", spec: { kind: "ma", method: "ema", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-3"], width: 1 } },
      { id: "ma60", spec: { kind: "ma", method: "sma", period: 60 }, panel: "price", visible: true, style: { colors: ["ind-4"], width: 1 } },
    ],
  }, "D")]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);
  const current = cell(page);
  const foldBox = current.locator("[data-indicator-fold-box]");
  const pill = current.getByRole("button", { name: /^지표 4/ });
  const thirdRow = current.locator('[data-indicator-row="ma20"]');
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  await expect(foldBox).not.toHaveAttribute("data-open", "");
  await expect(pill).toHaveAttribute("aria-expanded", "true");
  await expect(pill.locator("[data-fold-caret]")).toHaveAttribute("data-fold-caret", "up");
  await expect(thirdRow).toBeVisible();
  await expect(current.getByRole("button", { name: "항상 펼치기", exact: true })).toHaveCount(0);

  await thirdRow.hover();
  await thirdRow.getByRole("button", { name: /숨기기/ }).click();
  await expect(thirdRow.getByRole("button", { name: /보이기/ })).toHaveCount(1);

  await page.mouse.move(0, 0);
  await expect(thirdRow).toBeVisible();

  await pill.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(pill).toHaveAttribute("aria-expanded", "false");
  await expect(pill.locator("[data-fold-caret]")).toHaveAttribute("data-fold-caret", "down");
  await expect(thirdRow).toBeHidden();

  await pill.hover();
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(thirdRow).toBeHidden();

  await pill.click();
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  await expect(foldBox).not.toHaveAttribute("data-open", "");
  await expect(pill).toHaveAttribute("aria-expanded", "true");
  await expect(pill.locator("[data-fold-caret]")).toHaveAttribute("data-fold-caret", "up");
  await expect(thirdRow).toBeVisible();
});

test("두 차트 칸 중 한 칸만 지표를 접어도 다른 칸은 펼쳐진 채 유지되고 새로고침 뒤에도 칸별로 복원된다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(
    scenario,
    [
      chartWindow("cell-0", { indicators: movingAverages(4) }, "D"),
      chartWindow("cell-1", { indicators: movingAverages(4) }, "D"),
    ],
    { rows: [["cell-0", "cell-1"]] },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page, 1);
  await ready(page, 2);

  const first = cell(page, 1);
  const second = cell(page, 2);
  const firstFoldBox = first.locator("[data-indicator-fold-box]");
  const secondFoldBox = second.locator("[data-indicator-fold-box]");
  const firstPill = first.getByRole("button", { name: /^지표 4/ });
  const secondPill = second.getByRole("button", { name: /^지표 4/ });
  const firstRow = first.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="ma20"]');
  const secondRow = second.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="ma20"]');

  await expect(firstPill).toHaveAttribute("aria-expanded", "true");
  await expect(secondPill).toHaveAttribute("aria-expanded", "true");
  await expect(firstRow).toBeVisible();
  await expect(secondRow).toBeVisible();

  await firstPill.click();
  await expect(firstFoldBox).toHaveAttribute("data-folded", "");
  await expect(firstPill).toHaveAttribute("aria-expanded", "false");
  await expect(firstRow).toBeHidden();
  await expect(secondFoldBox).not.toHaveAttribute("data-folded", "");
  await expect(secondPill).toHaveAttribute("aria-expanded", "true");
  await expect(secondRow).toBeVisible();

  await page.reload();
  await ready(page, 1);
  await ready(page, 2);

  await expect(firstFoldBox).toHaveAttribute("data-folded", "");
  await expect(firstPill).toHaveAttribute("aria-expanded", "false");
  await expect(firstRow).toBeHidden();
  await expect(secondFoldBox).not.toHaveAttribute("data-folded", "");
  await expect(secondPill).toHaveAttribute("aria-expanded", "true");
  await expect(secondRow).toBeVisible();
});

test("이동평균선 3개를 모두 숨김 처리해도 지표 3 접기 버튼이 유지되어 접고 펼치며 다시 켤 수 있다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", { indicators: movingAverages(3) }, "D")]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);

  const current = cell(page);
  const foldBox = current.locator("[data-indicator-fold-box]");
  const pill = current.getByRole("button", { name: /^지표 3/ });
  await expect(pill).toBeVisible();
  await expect(pill).not.toHaveAttribute("data-all-hidden", "");
  await expect(pill).toHaveAttribute("aria-expanded", "true");

  const rightPanel = legendCard(page);
  const detail = detailRegion(page, "이동평균 설정");
  await openSettingsFromLegend(page, current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-name]'));
  await expect(detail).toBeVisible();
  for (const period of [5, 10, 20]) {
    await detail.getByRole("button", { name: `이동평균 ${period}`, exact: true }).click();
    await detail.getByRole("button", { name: "지표 숨기기", exact: true }).click();
    await expect(detail.getByRole("button", { name: "지표 보이기", exact: true })).toBeVisible();
    await expect(current.locator(`[data-indicator-group-item="ma${period}"]`)).toHaveAttribute("data-indicator-state", "hidden");
  }
  await closeGear(page);
  await expect(rightPanel).toBeHidden();

  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute("data-all-hidden", "");
  await expect(pill).toHaveAttribute("aria-expanded", "true");

  await pill.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(pill).toHaveAttribute("aria-expanded", "false");
  await expect(current.locator('[data-indicator-group="ma:sma"]')).toBeHidden();

  await page.reload();
  await ready(page);
  await expect(pill).toBeVisible();
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(pill).toHaveAttribute("aria-expanded", "false");

  await pill.click();
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  const ma5Item = current.locator('[data-indicator-group-item="ma5"]');
  await expect(ma5Item).toBeVisible();
  await openSettingsFromLegend(page, current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-name]'));
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "이동평균 5", exact: true }).click();
  await detail.getByRole("button", { name: "지표 보이기", exact: true }).click();
  await closeGear(page);
  await expect(ma5Item).not.toHaveAttribute("data-indicator-state", "hidden");
  await expect(pill).toBeVisible();
  await expect(pill).not.toHaveAttribute("data-all-hidden", "");
});

test("이동평균선 4개를 모두 숨김 처리해도 지표 4 버튼이 유지되고 접기·펼침과 설정 열기가 동작한다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", { indicators: movingAverages(4) }, "D")]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);

  const current = cell(page);
  const foldBox = current.locator("[data-indicator-fold-box]");
  const pill = current.getByRole("button", { name: /^지표 4/ });
  await expect(pill).toBeVisible();

  const rightPanel = legendCard(page);
  const detail = detailRegion(page, "이동평균 설정");
  await openSettingsFromLegend(page, current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-name]'));
  await expect(detail).toBeVisible();
  for (const period of [5, 10, 20, 60]) {
    await detail.getByRole("button", { name: `이동평균 ${period}`, exact: true }).click();
    await detail.getByRole("button", { name: "지표 숨기기", exact: true }).click();
    await expect(detail.getByRole("button", { name: "지표 보이기", exact: true })).toBeVisible();
  }
  await closeGear(page);
  await expect(rightPanel).toBeHidden();

  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute("data-all-hidden", "");
  await pill.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(pill).toHaveAttribute("aria-expanded", "false");

  await pill.click();
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  const ma20Item = current.locator('[data-indicator-group-item="ma20"]');
  await expect(ma20Item).toBeVisible();
  await openSettingsFromLegend(page, current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-name]'));
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "이동평균 20", exact: true }).click();
  await detail.getByRole("button", { name: "지표 보이기", exact: true }).click();
  await closeGear(page);
  await expect(pill).toBeVisible();
  await expect(pill).not.toHaveAttribute("data-all-hidden", "");
});

test("좁은 폭에서 넘쳐 최소 단계가 된 3개 지표를 드롭다운에서 연속 숨김해도 목록이 닫히지 않고 모두 숨긴 뒤에도 지표 3 버튼이 남는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedCharts(scenario, [chartWindow("cell-0", {
    indicators: [
      { id: "ma5", spec: { kind: "ma", method: "sma", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
      { id: "ma10", spec: { kind: "ma", method: "ema", period: 10 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
      { id: "bb20", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style: { colors: ["ind-3", "ind-3", "ind-3"], width: 1 } },
    ],
  }, "D")], { keepOthers: true });
  saveChartShare(scenario, 0.25);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);

  const current = cell(page);
  const pill = current.getByRole("button", { name: /^지표 3/ });
  await expect(page.locator("[data-legend-tier]").first()).toHaveAttribute("data-legend-tier", "minimal");
  await expect(pill).toBeVisible();
  await pill.click();
  await expect(pill).toHaveAttribute("aria-expanded", "true");

  for (const id of ["ma5", "ma10", "bb20"]) {
    const row = current.locator(`[data-indicator-row="${id}"]`);
    await expect(row).toBeVisible();
    await row.locator("[data-indicator-edit]").hover();
    await row.getByRole("button", { name: /숨기기/ }).click();
    await expect(row.getByRole("button", { name: /보이기/ })).toBeVisible();
  }

  await frames(page, 12);
  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute("data-all-hidden", "");
});

function maIndicators(periods: readonly number[], options: { visible?: boolean; prefix?: string } = {}): ChartSettings["indicators"] {
  const { visible = true, prefix = "ma" } = options;
  return periods.map((period, i) => ({
    id: `${prefix}${period}`,
    spec: { kind: "ma", method: "sma", period },
    panel: "price",
    visible,
    style: { colors: [COLORS[i % COLORS.length]!], width: 1 },
  }));
}

function periodChartSettings(extra: ChartSettings["indicators"], patch: Partial<ChartSettings> = {}): ChartSettings {
  return {
    ...SAVED_CHART_BASE_SETTINGS,
    visibleBars: 40,
    ...patch,
    indicators: [...SAVED_CHART_BASE_SETTINGS.indicators.filter((i) => i.panel !== "price"), ...extra],
  };
}

function replyPeriodBars(scenario: Scenario, period: Period, count: number): void {
  const bars: Bar[] = scenario.market.page({ symbol: "005930", venue: "combined", period, limit: Math.max(count, 60) }).bars.slice(-count);
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === period,
    { body: { symbol: "005930", venue: "combined", period, bars, current: null, nextBefore: null, seq: null } },
  );
}

async function pickToolbarPeriod(page: Page, label: string): Promise<void> {
  await pickChartPeriod(page, label);
  await expect(cell(page)).toHaveAttribute("aria-label", new RegExp(` ${label}$`));
  await expect(cell(page).locator("[data-legend-period]")).toHaveCount(0);
  await ready(page);
}

test("일·분봉과 주·월·분기·연봉 전환 및 소수 봉과 재무 패널에서도 지표 접기 UI와 개수가 유지된다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  replyPeriodBars(scenario, "5m", 60);
  replyPeriodBars(scenario, "D", 60);
  replyPeriodBars(scenario, "W", 40);
  replyPeriodBars(scenario, "M", 24);
  replyPeriodBars(scenario, "Q", 8);
  replyPeriodBars(scenario, "Y", 4);

  const byPeriod: PeriodSettingsMap = {
    minute: extractPeriodSettings(periodChartSettings(maIndicators([5, 10, 20, 60], { prefix: "min-ma" }))),
    W: extractPeriodSettings(periodChartSettings(maIndicators([5, 20, 60], { prefix: "w-ma" }))),
    M: extractPeriodSettings(periodChartSettings(maIndicators([5, 20, 60], { visible: false, prefix: "m-ma" }))),
    Q: extractPeriodSettings(periodChartSettings(
      [
        { id: "q-ma5", spec: { kind: "ma", method: "ema", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
        ...maIndicators([20, 60, 120, 240], { prefix: "q-ma" }),
        { id: "q-bb", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style: { colors: ["ind-1", "ind-2", "ind-3"], width: 1 } },
        { id: "q-ichi", spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 }, panel: "price", visible: true, style: { colors: ["ind-1", "ind-2", "ind-3", "ind-4", "ind-5"], width: 1 } },
        { id: "fin-rev", spec: { kind: "revenue" }, panel: "p-rev", visible: true, style: { colors: ["ind-1"], width: 1 } },
      ],
      { panels: [...SAVED_CHART_BASE_SETTINGS.panels, { id: "p-rev", stretch: 0.3 }] },
    )),
    Y: extractPeriodSettings(periodChartSettings([
      { id: "y-ma5", spec: { kind: "ma", method: "ema", period: 5 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
      ...maIndicators([20, 60, 120], { prefix: "y-ma" }),
    ])),
  };
  const daily = periodChartSettings(maIndicators([5, 10, 20, 60], { prefix: "d-ma" }));
  const bundle = serializeChartSettingsBundle(daily, "D", byPeriod);
  seedCharts(scenario, [{ id: "cell-0", kind: "chart", link: null, symbol: "005930", venue: "combined", period: "D", chartSettings: bundle }]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);

  const current = cell(page);
  const foldBox = current.locator("[data-indicator-fold-box]");
  const foldBtn = current.locator("[data-indicator-fold]");

  await expect(foldBtn).toContainText("지표 4");
  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");

  await pickToolbarPeriod(page, "주");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 3");
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");
  await expect(current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="w-ma20"]')).toBeHidden();
  await foldBtn.click();
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  await expect(current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="w-ma20"]')).toBeVisible();
  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");

  await pickToolbarPeriod(page, "월");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 3");
  await expect(foldBtn).toHaveAttribute("data-all-hidden", "");
  await expect(foldBox).toHaveAttribute("data-folded", "");

  await pickToolbarPeriod(page, "분기");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 7");
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await foldBtn.click();
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  await expect(current.locator('[data-indicator-row="q-ma5"] [data-indicator-values]')).not.toHaveText("—");
  await expect(current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item]')).toHaveCount(4);
  await expect(current.locator('[data-indicator-row="q-bb"] [data-indicator-values]')).toHaveText("———");
  await expect(current.locator('[data-indicator-row="q-ichi"] [data-indicator-values]')).toHaveText("—————");

  await pickToolbarPeriod(page, "년");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 4");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  const yMa5Row = current.locator('[data-indicator-row="y-ma5"]');
  await expect(yMa5Row.locator("[data-indicator-values]")).toHaveText("—");
  await yMa5Row.hover();
  await yMa5Row.getByRole("button", { name: /숨기기/ }).click();
  await expect(yMa5Row.getByRole("button", { name: /보이기/ })).toBeVisible();
  const yPanel = legendCard(page);
  const yDetail = detailRegion(page, "이동평균 설정");
  await openSettingsFromLegend(page, current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-name]'));
  await expect(yDetail).toBeVisible();
  for (const period of [20, 60, 120]) {
    await yDetail.getByRole("button", { name: `이동평균 ${period}`, exact: true }).click();
    await yDetail.getByRole("button", { name: "지표 숨기기", exact: true }).click();
    await expect(yDetail.getByRole("button", { name: "지표 보이기", exact: true })).toBeVisible();
  }
  await closeGear(page);
  await expect(yPanel).toBeHidden();
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toHaveAttribute("data-all-hidden", "");
  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");

  await pickToolbarPeriod(page, "5분");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 4");
  await expect(foldBox).toHaveAttribute("data-folded", "");
});

test("좁은 폭 최소 단계에서 열린 지표 목록은 Escape와 단축키 주기 전환으로 닫히며 범례 숨김 주기를 거쳐도 다시 열리지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  replyPeriodBars(scenario, "D", 60);
  replyPeriodBars(scenario, "W", 40);
  replyPeriodBars(scenario, "M", 24);
  replyPeriodBars(scenario, "Q", 6);
  replyPeriodBars(scenario, "Y", 1);

  const byPeriod: PeriodSettingsMap = {
    W: extractPeriodSettings(periodChartSettings(maIndicators([5, 20, 60], { prefix: "w-ma" }), { showLegend: false })),
    M: extractPeriodSettings(periodChartSettings(maIndicators([5, 20, 60], { prefix: "m-ma" }))),
    Q: extractPeriodSettings(periodChartSettings(maIndicators([5, 20, 60, 120], { prefix: "q-ma" }))),
    Y: extractPeriodSettings(periodChartSettings(maIndicators([5, 20], { visible: false, prefix: "y-ma" }))),
  };
  const daily = periodChartSettings(maIndicators([5, 10, 20, 60], { prefix: "d-ma" }));
  const bundle = serializeChartSettingsBundle(daily, "D", byPeriod);
  seedCharts(
    scenario,
    [{ id: "cell-0", kind: "chart", link: null, symbol: "005930", venue: "combined", period: "D", chartSettings: bundle }],
    { keepOthers: true },
  );
  saveChartShare(scenario, 0.22);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);

  const current = cell(page);
  const foldBox = current.locator("[data-indicator-fold-box]");
  const foldBtn = current.locator("[data-indicator-fold]");
  await expect(page.locator("[data-legend-tier]").first()).toHaveAttribute("data-legend-tier", "minimal");

  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-open", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(foldBox).not.toHaveAttribute("data-open", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");

  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-open", "");
  await page.keyboard.press("w");
  await expect(current).toHaveAttribute("aria-label", / 주$/);
  await ready(page);
  await page.keyboard.press("m");
  await expect(current).toHaveAttribute("aria-label", / 월$/);
  await ready(page);
  await expect(foldBox).not.toHaveAttribute("data-open", "");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 3");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");

  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-open", "");
  await page.keyboard.press("BracketRight");
  await expect(current).toHaveAttribute("aria-label", / 분기$/);
  await ready(page);
  await expect(foldBox).not.toHaveAttribute("data-open", "");
  await expect(foldBtn).toContainText("지표 4");

  await page.keyboard.press("BracketRight");
  await expect(current).toHaveAttribute("aria-label", / 년$/);
  await ready(page);
  await expect(foldBox).not.toHaveAttribute("data-open", "");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 2");
  await expect(foldBtn).toHaveAttribute("data-all-hidden", "");
});

test("가격 오버레이 지표가 1~3개인 주·일·월봉에서도 접기 버튼이 항상 보이고 토글 상태가 주기 전환과 새로고침에 유지된다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  replyPeriodBars(scenario, "W", 40);
  replyPeriodBars(scenario, "D", 60);
  replyPeriodBars(scenario, "M", 24);
  replyPeriodBars(scenario, "Q", 12);

  const byPeriod: PeriodSettingsMap = {
    D: extractPeriodSettings(periodChartSettings(maIndicators([5, 20], { prefix: "d-ma" }))),
    M: extractPeriodSettings(periodChartSettings(maIndicators([5, 20, 60], { prefix: "m-ma" }))),
    Q: extractPeriodSettings(periodChartSettings([])),
  };
  const weekly = periodChartSettings(maIndicators([5], { prefix: "w-ma" }));
  const bundle = serializeChartSettingsBundle(weekly, "W", byPeriod);
  seedCharts(scenario, [{ id: "cell-0", kind: "chart", link: null, symbol: "005930", venue: "combined", period: "W", chartSettings: bundle }]);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await ready(page);

  const current = cell(page);
  const foldBox = current.locator("[data-indicator-fold-box]");
  const foldBtn = current.locator("[data-indicator-fold]");

  await expect(page.locator("[data-legend-tier]").first()).toHaveAttribute("data-legend-tier", "compact");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 1");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  await expect(current.locator('[data-indicator-row="w-ma5"]')).toBeVisible();

  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");
  await expect(current.locator('[data-indicator-row="w-ma5"]')).toBeHidden();

  await pickToolbarPeriod(page, "일");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 2");
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");
  await expect(current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="d-ma20"]')).toBeHidden();

  await foldBtn.click();
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  await expect(current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="d-ma20"]')).toBeVisible();

  await pickToolbarPeriod(page, "월");
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 3");
  await expect(foldBox).not.toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  await expect(current.locator('[data-indicator-group="ma:sma"] [data-indicator-group-item="m-ma60"]')).toBeVisible();

  await foldBtn.click();
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");

  await page.reload();
  await ready(page);
  await expect(foldBtn).toBeVisible();
  await expect(foldBtn).toContainText("지표 3");
  await expect(foldBox).toHaveAttribute("data-folded", "");
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");

  await pickToolbarPeriod(page, "분기");
  await expect(foldBtn).toBeHidden();
});
