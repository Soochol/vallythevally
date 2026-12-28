import type { Locator, Page } from "@playwright/test";
import type { UTCTimestamp } from "lightweight-charts";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutSync } from "../src/api/generated/LayoutSync";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { fromChartTime, toChartTime } from "../src/lib/time";
import type { CrosshairSyncPref } from "../src/persist/uiState";
import { installChartProbe } from "./chart-probe";
import { closeChartSettings, openChartSettings, settingsPanel, pickBarCount } from "./chart-settings-menu";
import { type Scenario, cell, chartFrame, chartOf, DEFAULT_LAYOUT_ID, expect, SEARCH_BUTTON_TITLE, test, pollSaved } from "./harness";
import { layoutTrigger, openOverview, workspaceSettled } from "./workspace-overview";

declare global {
  interface Window { pointedCrosshairTime: UTCTimestamp | null; nativeCrosshairEvents: (UTCTimestamp | null)[] }
}

test.use({ clockStart: "20261109100000" });

const DAY = 86400;
const LAST = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const TARGET = LAST - DAY;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 50 };
const marker = (page: Page, n = 2) => chartOf(cell(page, n)).locator("[data-synced-crosshair]");
const bar = (t: number, i: number): Bar => ({ t, o: 50000 + i * 20, h: 50100 + i * 20, l: 49900 + i * 20, c: 50050 + i * 20, v: 1000 + i });
const daily = Array.from({ length: 80 }, (_, i) => bar(LAST - (79 - i) * DAY, i));
const intraday = Array.from({ length: 3 }, (_, day) => Array.from({ length: 12 }, (_, i) => bar(LAST - (2 - day) * DAY + 9 * 3600 + i * 300, day * 12 + i))).flat();

function seed(scenario: Scenario, source: Period, follower: Period, symbol = "005930") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: source, chartSettings: SETTINGS },
    { id: "cell-1", link: "b", kind: "chart", symbol, venue: "combined", period: follower, chartSettings: SETTINGS },
  ];
  const canvas = {
    rects: {
      "cell-0": { x: 0, y: 0, w: 0.49, h: 1 },
      "cell-1": { x: 0.51, y: 0, w: 0.49, h: 1 },
    },
    order: ["cell-0", "cell-1"],
  };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
}

async function ready(page: Page) {
  await page.goto("/chart");
  for (const n of [1, 2]) await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => window.chartProbes?.length ?? 0)).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}

async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function point(page: Page, n: number, time: number) {
  const position = await page.evaluate(({ n, time }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(time);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("가리킬 봉이 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.62 };
  }, { n, time: toChartTime(time) });
  await page.mouse.move(position.x, position.y);
  await frames(page);
}

async function markerAt(page: Page, n: number, time: number) {
  const shown = marker(page, n);
  await expect(shown).toBeVisible();
  const expected = await page.evaluate(({ n, time }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    return probe?.chart.timeScale().timeToCoordinate(time);
  }, { n, time: toChartTime(time) });
  const actual = await shown.locator("div").first().evaluate((line) => Number.parseFloat(line.style.left));
  expect(expected).not.toBeNull();
  expect(Math.abs(actual - Number(expected))).toBeLessThan(1);
  const label = shown.locator("div").last();
  const box = await label.boundingBox();
  const host = await chartOf(cell(page, n)).boundingBox();
  if (!box || !host) throw new Error("시간 꼬리표가 없습니다");
  expect(box.x).toBeGreaterThanOrEqual(host.x);
  expect(box.x + box.width).toBeLessThanOrEqual(host.x + host.width);
  expect(await shown.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
}

async function labelPlace(page: Page, n: number) {
  const width = await page.evaluate((n) => window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `))!.chart.timeScale().width(), n);
  const shown = marker(page, n);
  const x = await shown.locator("div").first().evaluate((line) => Number.parseFloat(line.style.left));
  const [box, host] = await Promise.all([shown.locator("div").last().boundingBox(), shown.boundingBox()]);
  if (!box || !host) throw new Error("시간 꼬리표가 없습니다");
  return { left: box.x - host.x, centered: x - box.width / 2, end: width - box.width };
}

async function bitmap(page: Page, n = 2) {
  return page.evaluate((n) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${n}: `));
    if (!probe) throw new Error("차트 이미지가 없습니다");
    return probe.chart.takeScreenshot(true, false).toDataURL();
  }, n);
}

async function legend(locator: Locator) {
  return locator.locator("[data-price-row], [data-ohlc]").allTextContents();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(installChartProbe);
  await page.route("**/api/bars?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars: query.get("period") === "5m" ? intraday : daily, current: null, nextBefore: null, seq: null } });
  });
});

test("맞춘 십자선의 시간 꼬리표는 선 가운데에 놓이고 양 끝에서는 그림 안에 멈춘다", async ({ page, scenario }) => {
  seed(scenario, "D", "D");
  await ready(page);
  await page.evaluate(() => { for (const { chart } of window.chartProbes) chart.timeScale().setVisibleLogicalRange({ from: 40, to: 79 }); });
  await frames(page);

  await point(page, 1, LAST - 20 * DAY);
  const middle = await labelPlace(page, 2);
  expect(Math.abs(middle.left - middle.centered)).toBeLessThanOrEqual(1);

  await point(page, 1, LAST - 38 * DAY);
  const start = await labelPlace(page, 2);
  expect(start.centered).toBeLessThan(0);
  expect(Math.abs(start.left)).toBeLessThanOrEqual(1);

  await point(page, 1, LAST - DAY);
  const end = await labelPlace(page, 2);
  expect(end.centered).toBeGreaterThan(end.end);
  expect(Math.abs(end.left - end.end)).toBeLessThanOrEqual(1);
});

for (const [source, follower, symbol] of [
  ["D", "5m", "005930"],
  ["5m", "D", "005930"],
  ["D", "D", "000660"],
  ["D", "D", "005930"],
] satisfies [Period, Period, string][]) {
  test(`${source} → ${follower} ${symbol}: 시각을 맞추고 범례·가격선·이미지를 지킨다`, async ({ page, scenario }) => {
    seed(scenario, source, follower, symbol);
    await ready(page);
    const beforeLegend = await legend(chartFrame(page, 2));
    const beforeBitmap = await bitmap(page);
    const range = await page.evaluate(() => window.chartProbes[1]?.chart.timeScale().getVisibleLogicalRange());
    const sourceTime = TARGET + (source === "5m" ? 9 * 3600 + 1500 : 0);
    const followerTime = TARGET + (follower === "5m" ? 9 * 3600 : 0);
    await point(page, 1, sourceTime);
    await markerAt(page, 2, followerTime);
    await expect(marker(page)).toHaveText(follower === "5m" ? "2026-11-08 09:00" : "2026-11-08");
    expect(await legend(chartFrame(page, 2))).toEqual(beforeLegend);
    expect(await bitmap(page)).toBe(beforeBitmap);
    expect(await page.evaluate(() => window.chartProbes[1]?.chart.timeScale().getVisibleLogicalRange())).toEqual(range);
    const children = await marker(page).locator("div").all();
    expect(children).toHaveLength(2);
    expect(await children[0]?.evaluate((line) => line.style.width)).toBe("0px");
    await point(page, 1, sourceTime + DAY);
    await markerAt(page, 2, followerTime + DAY);
    await page.mouse.move(2, 2);
    await expect(marker(page)).toBeHidden();
  });
}

const settingsDialog = settingsPanel;
const crosshairPick = (page: Page) => settingsDialog(page).getByRole("group", { name: "십자선 연동", exact: true });

type CrosshairChoiceLabel = "끔" | "모든 차트" | "같은 종목" | "같은 그룹";

async function pickCrosshair(page: Page, choice: CrosshairChoiceLabel) {
  await crosshairPick(page).getByRole("button", { name: choice, exact: true }).click();
  await expectCrosshair(page, choice);
}

const expectCrosshair = (page: Page, choice: CrosshairChoiceLabel) => expect(crosshairPick(page).getByRole("button", { name: choice, exact: true })).toHaveAttribute("aria-pressed", "true");

async function openTimeSettings(page: Page) {
  await openChartSettings(page);
}

const closeSettings = closeChartSettings;

type ScopeChart = { period: Period; symbol: string; link: LayoutWindow["link"] };

function seedCharts(scenario: Scenario, charts: ScopeChart[], crosshairSync?: CrosshairSyncPref, sync?: Partial<LayoutSync>) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = charts.map(({ period, symbol, link }, i) => ({ id: `cell-${i}`, link, kind: "chart", symbol, venue: "combined", period, chartSettings: SETTINGS }));
  const count = charts.length;
  const cols = count <= 2 ? count : 2;
  const rows = Math.ceil(count / cols);
  const rects = Object.fromEntries(windows.map((win, i) => [win.id, {
    x: (i % cols) / cols,
    y: Math.floor(i / cols) / rows,
    w: 1 / cols - 0.01,
    h: 1 / rows - 0.01,
  }]));
  scenario.documents.saveLayout({
    ...layout,
    sync: { ...layout.sync, ...sync },
    windows,
    placement: { v: 1, dock: null, canvas: { rects, order: windows.map((w) => w.id) } },
    revision: layout.revision + 1,
  });
  if (crosshairSync) {
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), crosshairSync });
  }
}

async function readyAll(page: Page, count: number) {
  await page.goto("/chart");
  for (let n = 1; n <= count; n++) await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => page.evaluate(() => window.chartProbes?.length ?? 0)).toBeGreaterThanOrEqual(count);
  await page.evaluate(() => document.fonts.ready);
  await frames(page);
}

test("펼쳐 보기에서 십자선 연동이 제거되고 차트 설정에서 전역으로 켜고 끄며 범위를 저장한다", async ({ page, scenario }) => {
  seed(scenario, "D", "D");
  await ready(page);

  await openOverview(page);
  await expect(layoutTrigger(page)).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("group", { name: "십자선 연동", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(layoutTrigger(page)).toHaveAttribute("aria-expanded", "false");
  await workspaceSettled(page);

  await point(page, 1, TARGET);
  await expect(marker(page)).toBeVisible();

  await openTimeSettings(page);
  await expectCrosshair(page, "모든 차트");
  await pickCrosshair(page, "끔");
  await closeSettings(page);

  await expect(marker(page)).toBeHidden();
  await pollSaved(() => scenario.documents.uiPrefs().crosshairSync).toEqual({ enabled: false, scope: "all" });
  await point(page, 1, LAST);
  await expect(marker(page)).toBeHidden();

  await page.reload();
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await openTimeSettings(page);
  await expectCrosshair(page, "끔");
  await pickCrosshair(page, "같은 그룹");
  await pollSaved(() => scenario.documents.uiPrefs().crosshairSync).toEqual({ enabled: true, scope: "link" });
  await pickCrosshair(page, "같은 종목");
  await pollSaved(() => scenario.documents.uiPrefs().crosshairSync).toEqual({ enabled: true, scope: "symbol" });

  await pickBarCount(page, "보이는 봉", "120봉");
  await settingsDialog(page).getByRole("button", { name: "처음 값으로", exact: true }).click();
  await expectCrosshair(page, "같은 종목");
  await closeSettings(page);

  await page.mouse.move(2, 2);
  await expect(marker(page)).toBeHidden();
  await point(page, 1, TARGET);
  await expect(marker(page)).toBeVisible();
});

test("기존 레이아웃의 십자선 연동 설정은 UiState에 값이 없을 때 한 번 마이그레이션된다", async ({ page, scenario }) => {
  seedCharts(scenario, [
    { period: "D", symbol: "005930", link: null },
    { period: "5m", symbol: "005930", link: null },
    { period: "D", symbol: "000660", link: null },
  ], undefined, { crosshair: true, crosshairScope: "symbol" });
  await readyAll(page, 3);
  await pollSaved(() => scenario.documents.uiPrefs().crosshairSync).toEqual({ enabled: true, scope: "symbol" });
  await point(page, 1, TARGET);
  await markerAt(page, 2, TARGET + 9 * 3600);
  await expect(marker(page, 3)).toBeHidden();
});

test("같은 종목 범위는 같은 종목의 다른 주기 차트만 따르고 종목을 맞추면 그 뒤로 따른다", async ({ page, scenario }) => {
  seedCharts(scenario, [
    { period: "D", symbol: "005930", link: null },
    { period: "5m", symbol: "005930", link: null },
    { period: "D", symbol: "000660", link: null },
  ], { enabled: true, scope: "symbol" });
  await readyAll(page, 3);
  await point(page, 1, TARGET);
  await markerAt(page, 2, TARGET + 9 * 3600);
  await expect(marker(page, 3)).toBeHidden();
  await page.mouse.move(2, 2);
  await expect(marker(page, 2)).toBeHidden();
  await cell(page, 3).focus();
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색", exact: true });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("005930");
  await dialog.getByRole("option").filter({ hasText: "005930" }).click();
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await point(page, 1, TARGET);
  await markerAt(page, 3, TARGET);
  await markerAt(page, 2, TARGET + 9 * 3600);
});

test("같은 연동 그룹 범위는 같은 색 차트만 따르고 연동 그룹이 꺼진 차트는 보내지도 받지도 않는다", async ({ page, scenario }) => {
  seedCharts(scenario, [
    { period: "D", symbol: "005930", link: "a" },
    { period: "5m", symbol: "005930", link: "a" },
    { period: "D", symbol: "005930", link: "b" },
    { period: "D", symbol: "005930", link: null },
  ], { enabled: true, scope: "link" });
  await readyAll(page, 4);
  await point(page, 1, TARGET);
  await markerAt(page, 2, TARGET + 9 * 3600);
  await expect(marker(page, 3)).toBeHidden();
  await expect(marker(page, 4)).toBeHidden();
  await page.mouse.move(2, 2);
  await point(page, 4, TARGET);
  await expect(marker(page, 1)).toBeHidden();
  await expect(marker(page, 2)).toBeHidden();
  await expect(marker(page, 3)).toBeHidden();
  await page.mouse.move(2, 2);
  await point(page, 3, TARGET);
  await expect(marker(page, 1)).toBeHidden();
  await expect(marker(page, 2)).toBeHidden();
  await expect(marker(page, 4)).toBeHidden();
});

test("없는 시각과 화면 밖 봉은 표시하거나 과거 봉을 요청하지 않는다", async ({ page, scenario }) => {
  seed(scenario, "D", "5m");
  const requests: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/bars") requests.push(request.url()); });
  await ready(page);
  const before = [...requests];
  await point(page, 1, LAST - 10 * DAY);
  await expect(marker(page)).toBeHidden();
  expect(requests).toEqual(before);
  await point(page, 1, TARGET);
  await expect(marker(page)).toBeVisible();
  await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 2: "));
    probe?.chart.timeScale().setVisibleLogicalRange({ from: 25, to: 40 });
  });
  await expect(marker(page)).toBeHidden();
  const afterRange = [...requests];
  await point(page, 1, LAST - 2 * DAY);
  await expect(marker(page)).toBeHidden();
  expect(requests).toEqual(afterRange);
});

test("연동이 켜진 따르는 차트에서 추세선을 그릴 수 있다", async ({ page, scenario }) => {
  seed(scenario, "D", "D", "000660");
  await ready(page);
  await point(page, 1, TARGET);
  await expect(marker(page)).toBeVisible();
  await cell(page, 2).focus();
  await page.keyboard.press("T");
  const box = await chartOf(cell(page, 2)).boundingBox();
  if (!box) throw new Error("따르는 차트가 없습니다");
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.4, { steps: 10 });
  await page.mouse.up();
  await pollSaved(() => scenario.documents.drawings("000660").length).toBe(1);
  expect(scenario.documents.drawings("000660")[0]?.tool).toBe("trendline");
});

test("포인터를 멈춘 채 휠로 확대해도 보내는 차트의 새 시각을 따른다", async ({ page, scenario }) => {
  seed(scenario, "D", "D", "000660");
  await ready(page);
  await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    probe?.chart.subscribeCrosshairMove(({ time }) => { window.pointedCrosshairTime = typeof time === "number" ? time : null; });
  });
  const start = LAST - 20 * DAY;
  await point(page, 1, start);
  await markerAt(page, 2, start);
  await page.mouse.wheel(0, -250);
  await expect.poll(() => page.evaluate(() => window.pointedCrosshairTime)).not.toBe(toChartTime(start));
  await frames(page);
  const target = await page.evaluate(() => window.pointedCrosshairTime);
  if (target === null) throw new Error("확대 뒤 십자선 시각이 없습니다");
  await markerAt(page, 2, fromChartTime(target));
});

async function topLayers(page: Page, n: number) {
  return chartOf(cell(page, n)).locator("canvas").evaluateAll((canvases) => (canvases as HTMLCanvasElement[])
    .filter((canvas) => canvas.style.zIndex === "2")
    .map((canvas) => ({
      shown: getComputedStyle(canvas).visibility === "visible",
      drawn: canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.some((value) => value !== 0),
    })));
}

test("십자선을 그리는 위쪽 캔버스는 그린 것이 있을 때만 보이고, 숨은 동안에도 휠과 끌기를 받는다", async ({ page, scenario }) => {
  seed(scenario, "D", "D", "000660");
  await ready(page);
  const expectShown = async (n: number, shown: boolean) => {
    await frames(page);
    const layers = await topLayers(page, n);
    expect(layers.length).toBeGreaterThan(0);
    for (const layer of layers) expect(layer.shown).toBe(layer.drawn);
    expect(layers.some((layer) => layer.shown)).toBe(shown);
  };
  await page.mouse.move(2, 2);
  await expectShown(1, false);
  await expectShown(2, false);
  await point(page, 1, TARGET);
  await expectShown(1, true);
  await expectShown(2, false);
  await point(page, 2, TARGET);
  await expectShown(1, false);
  await expectShown(2, true);
  await page.mouse.move(2, 2);
  await expectShown(2, false);

  const range = () => page.evaluate(() => window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 2: "))!.chart.timeScale().getVisibleLogicalRange()!);
  const box = (await chartOf(cell(page, 2)).boundingBox())!;
  const center = { x: box.x + box.width * 0.4, y: box.y + box.height * 0.5 };
  const hidden = await range();
  await chartOf(cell(page, 2)).locator("canvas").first().dispatchEvent("wheel", { deltaY: -250, bubbles: true, cancelable: true, clientX: center.x, clientY: center.y });
  await expect.poll(async () => { const now = await range(); return now.to - now.from; }).toBeLessThan(hidden.to - hidden.from);
  const zoomed = await range();
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 80, center.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await range()).from).toBeLessThan(zoomed.from);
});
