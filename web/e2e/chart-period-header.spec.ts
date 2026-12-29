import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { formatBarTime } from "../src/lib/time";
import { chartPriceRow } from "./chart-head";
import { headWords } from "./fixtures/head-words";
import {
  canvasWindow,
  cell,
  chartFrame,
  chartPeriods,
  DEFAULT_LAYOUT_ID,
  expect,
  openChart,
  pickChartPeriod,
  reloadChart,
  type Scenario,
  SEARCH_BUTTON_TITLE,
  test,
  windowHeaderById,
} from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SCREENS = path.resolve("../target/ux-screens");
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const MINUTE_LABELS = ["1분", "3분", "5분", "10분", "15분", "30분", "60분", "120분", "240분"] as const;
const CALENDAR_LABELS = ["일", "주", "월", "분기", "년"] as const;
const WIDTHS = [640, 480, 360, 300] as const;
const EXPANDED_MIN_WIDTH = { dock: 608, canvas: 688 } as const;
const PAST_VIEW_EXPANDED_MIN_WIDTH = { dock: 828, canvas: 880 } as const;
const PAST_VIEW_TITLE_WIDTHS = { dock: [640, 652, 680, 720, 800, 827, 828], canvas: [660, 688, 692, 720, 760, 800, 879, 880] } as const;

type Box = { x: number; y: number; width: number; height: number };

const HEAD_WORD_SELECTORS = [
  ":scope > .link-dot",
  ":scope > .window-head-slot[data-head-slot=title] > *",
  ":scope > .head-lead-tools > *",
] as const;

const HEAD_ACTION_SELECTORS = [
  ":scope > .window-actions > .head-tools > *",
  ":scope > .window-actions > .window-frame-ctl > *",
] as const;

function chartWin(id: string, symbol: string, period: Period = "D"): LayoutWindow {
  return { id, link: null, kind: "chart", symbol, venue: "combined", period, chartSettings: SETTINGS };
}

function seedDock(scenario: Scenario, period: Period = "D") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [chartWin("cell-0", "005930", period), { id: "watchlist", link: null, kind: "watchlist" }];
  const root = {
    kind: "split" as const,
    dir: "row" as const,
    ratio: 0.72,
    first: { kind: "group" as const, id: "g1", tabs: ["cell-0"], active: "cell-0" },
    second: { kind: "group" as const, id: "g2", tabs: ["watchlist"], active: "watchlist" },
  };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
}

function seedFloat(scenario: Scenario, period: Period = "D") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [chartWin("cell-0", "005930", period), { id: "watchlist", link: null, kind: "watchlist" }];
  const root = { kind: "group" as const, id: "g1", tabs: ["watchlist"], active: "watchlist" };
  const floats = [{ window: "cell-0", rect: { x: 0.08, y: 0.08, w: 0.56, h: 0.7 } }];
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
}

function seedCanvas(scenario: Scenario, period: Period = "D", withWatchlist = true) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = withWatchlist
    ? [chartWin("cell-0", "005930", period), { id: "watchlist", link: null, kind: "watchlist" }]
    : [chartWin("cell-0", "005930", period)];
  const rects = withWatchlist
    ? { "cell-0": { x: 0.02, y: 0.02, w: 0.65, h: 0.85 }, watchlist: { x: 0.7, y: 0.02, w: 0.28, h: 0.85 } }
    : { "cell-0": { x: 0.02, y: 0.02, w: 0.5, h: 0.85 } };
  const order = withWatchlist ? ["watchlist", "cell-0"] : ["cell-0"];
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order } }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

function seedTwoCanvasCharts(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [chartWin("cell-0", "005930", "D"), chartWin("cell-1", "000660", "3m")];
  const canvas = {
    rects: {
      "cell-0": { x: 0.01, y: 0.02, w: 0.48, h: 0.88 },
      "cell-1": { x: 0.51, y: 0.02, w: 0.48, h: 0.88 },
    },
    order: ["cell-0", "cell-1"],
  };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소의 자리를 찾았습니다");
  return box;
}

async function textStyleOf(locator: Locator): Promise<{ background: string; color: string; weight: number }> {
  return locator.evaluate((el) => {
    const css = getComputedStyle(el);
    return { background: css.backgroundColor, color: css.color, weight: Number(css.fontWeight) };
  });
}

async function saveScreen(page: Page, filename: string): Promise<void> {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, filename) });
}

async function expectExpandedSelectedText(page: Page, minuteLabel = "3분"): Promise<void> {
  const periods = chartPeriods(page);
  await expect(periods).toBeVisible();
  await expect(periods).not.toHaveAttribute("data-compact", "");
  const buttons = periods.getByRole("button");
  await expect(buttons).toHaveText([minuteLabel, ...CALENDAR_LABELS]);
  const pressed = periods.locator('[aria-pressed="true"]');
  await expect(pressed).toHaveCount(1);
  await expect(pressed).toHaveText("일");
  const selected = await textStyleOf(pressed);
  const unselected = await textStyleOf(periods.getByRole("button", { name: "주", exact: true }));
  expect(selected.background).toBe("rgba(0, 0, 0, 0)");
  expect(selected.color).not.toBe(unselected.color);
  expect(selected.weight).toBeGreaterThan(unselected.weight);
}

async function resizeCanvasWindow(page: Page, id: string, targetWidth: number): Promise<void> {
  const frame = canvasWindow(page, id);
  const current = await boxOf(frame);
  const delta = targetWidth - current.width;
  if (Math.abs(delta) >= 0.5) {
    const handle = await boxOf(frame.locator('[data-resize-handle="e"]'));
    const cx = handle.x + handle.width / 2;
    const cy = handle.y + handle.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    if (Math.abs(delta) < 4) await page.mouse.move(cx + (delta < 0 ? -12 : 12), cy, { steps: 2 });
    await page.mouse.move(cx + delta, cy, { steps: 4 });
    await page.mouse.up();
  }
  await expect.poll(async () => Math.round((await boxOf(frame)).width)).toBe(targetWidth);
}

async function resizeDockChart(page: Page, targetWidth: number): Promise<void> {
  const frame = chartFrame(page);
  const current = await boxOf(frame);
  const delta = targetWidth - current.width;
  if (Math.abs(delta) >= 0.5) {
    const divider = await boxOf(page.locator(".dock-divider").first());
    const cx = divider.x + divider.width / 2;
    const cy = divider.y + divider.height / 2;
    await page.keyboard.down("Alt");
    try {
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + delta, cy, { steps: 4 });
      await page.mouse.up();
    } finally {
      await page.keyboard.up("Alt");
    }
  }
  await expect.poll(async () => Math.round((await boxOf(frame)).width)).toBe(targetWidth);
}

async function visibleBoxes(header: Locator, selectors: readonly string[]): Promise<Box[]> {
  const boxes: Box[] = [];
  for (const selector of selectors) {
    const matches = header.locator(selector);
    const count = await matches.count();
    for (let i = 0; i < count; i++) {
      const item = matches.nth(i);
      if (!(await item.isVisible())) continue;
      const box = await item.boundingBox();
      if (box && box.width > 0 && box.height > 0) boxes.push(box);
    }
  }
  return boxes;
}

function expectInsideAndNonOverlapping(headerBox: Box, boxes: readonly Box[], label: string): void {
  expect(boxes.length, `${label} 보이는 항목 수`).toBeGreaterThan(0);
  for (const [i, box] of boxes.entries()) {
    expect(box.x, `${label} 항목 ${i} 왼쪽 경계`).toBeGreaterThanOrEqual(headerBox.x - 1);
    expect(box.x + box.width, `${label} 항목 ${i} 오른쪽 경계`).toBeLessThanOrEqual(headerBox.x + headerBox.width + 1);
    expect(box.y, `${label} 항목 ${i} 위 경계`).toBeGreaterThanOrEqual(headerBox.y - 1);
    expect(box.y + box.height, `${label} 항목 ${i} 아래 경계`).toBeLessThanOrEqual(headerBox.y + headerBox.height + 1);
    if (i > 0) {
      expect(box.x, `${label} 항목 ${i - 1}-${i} 겹침`).toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.width - 1);
    }
  }
}

async function expectHeaderGeometry(page: Page, header: Locator, selectors: readonly string[], height: number, label: string): Promise<void> {
  const headerBox = await boxOf(header);
  expect(Math.abs(headerBox.height - height), `${label} 머리 높이`).toBeLessThanOrEqual(1);
  expectInsideAndNonOverlapping(headerBox, await visibleBoxes(header, selectors), label);
  const periodButtons = await visibleBoxes(chartPeriods(page), [":scope > button"]);
  expectInsideAndNonOverlapping(headerBox, periodButtons, `${label} 봉 주기 버튼`);
}

async function enterPastView(page: Page, scenario: Scenario): Promise<void> {
  const barsPage = scenario.market.page({ symbol: "005930", period: "D" });
  const all = barsPage.current ? [...barsPage.bars, barsPage.current] : barsPage.bars;
  const targetDate = formatBarTime(all.at(-6)!.t, "D");
  await cell(page, 1).focus();
  await page.keyboard.press("Alt+Shift+KeyG");
  const calendar = page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
  await expect(calendar).toBeVisible();
  await calendar.locator(`[data-date="${targetDate}"]`).click();
  await expect(calendar).toBeHidden();
  await expect(chartFrame(page).locator("[data-jump-chip]")).toBeVisible();
}

for (const placement of ["dock", "float", "canvas"] as const) {
  test(`넓은 ${placement} 차트 머리 오른쪽에 펼친 봉 주기 6개가 달력·설정 왼쪽에 놓이고 다크·화이트에서 고른 주기만 진한 글자다`, async ({ page, scenario }) => {
    if (placement === "dock") seedDock(scenario, "D");
    else if (placement === "float") seedFloat(scenario, "D");
    else seedCanvas(scenario, "D");

    await openChart(page);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    const frame = chartFrame(page);
    expect((await boxOf(frame)).width).toBeGreaterThanOrEqual(EXPANDED_MIN_WIDTH.canvas);
    await expectExpandedSelectedText(page);

    const lead = frame.locator("[data-legend-head]").getByRole("heading");
    const periodsBox = await boxOf(chartPeriods(page));
    const leadBox = await boxOf(lead);
    const calendarBox = await boxOf(frame.getByRole("button", { name: "과거 날짜 선택", exact: true }));
    const settingsBox = await boxOf(frame.getByRole("button", { name: "지표·설정", exact: true }));
    expect(periodsBox.x).toBeGreaterThanOrEqual(leadBox.x + leadBox.width - 1);
    expect(periodsBox.x + periodsBox.width).toBeLessThanOrEqual(calendarBox.x + 1);
    expect(calendarBox.x + calendarBox.width).toBeLessThanOrEqual(settingsBox.x + 1);

    await saveScreen(page, `period-${placement}-dark.png`);

    await page.evaluate(() => localStorage.setItem("vally.theme", "editorial-light"));
    await reloadChart(page);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expectExpandedSelectedText(page);
    await saveScreen(page, `period-${placement}-light.png`);
  });
}

test("차트 폭 688px에서 펼침, 687px에서 1개 콤팩트 메뉴, 300px에서도 더 보기 밖에 봉 주기가 남는다", async ({ page, scenario }) => {
  seedCanvas(scenario, "3m", false);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const frame = canvasWindow(page, "cell-0");
  const periods = chartPeriods(page);

  await resizeCanvasWindow(page, "cell-0", 688);
  await expect(periods).not.toHaveAttribute("data-compact", "");
  await expect(periods.getByRole("button")).toHaveText(["3분", ...CALENDAR_LABELS]);
  await expect(periods.getByRole("button", { name: "분봉", exact: true })).toHaveAttribute("aria-pressed", "true");
  await saveScreen(page, "period-widths-688.png");

  await resizeCanvasWindow(page, "cell-0", 687);
  await expect(periods).toHaveAttribute("data-compact", "");
  const compactButton = periods.getByRole("button");
  await expect(compactButton).toHaveCount(1);
  await expect(compactButton).toHaveText("3분");
  await expect(compactButton).toHaveAttribute("aria-pressed", "true");
  await expect(compactButton.locator("svg")).toHaveCount(1);
  await saveScreen(page, "period-widths-687.png");

  await compactButton.click();
  const menu = page.getByRole("menu", { name: "봉 주기", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitemradio")).toHaveText([...MINUTE_LABELS, ...CALENDAR_LABELS]);
  await expect(menu.getByRole("menuitemradio", { name: "3분", exact: true })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "일", exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);
  await expect(compactButton).toHaveText("일");

  await resizeCanvasWindow(page, "cell-0", 300);
  await expect(periods).toHaveAttribute("data-compact", "");
  await expect(compactButton).toBeVisible();
  const more = frame.getByTestId("chart-head-more");
  await expect(more).toBeVisible();
  const compactBox = await boxOf(compactButton);
  const moreBox = await boxOf(more);
  expect(compactBox.x + compactBox.width).toBeLessThanOrEqual(moreBox.x + 1);
  await saveScreen(page, "period-widths-300.png");

  await more.click();
  const toolsPopover = page.getByTestId("chart-head-tools");
  await expect(toolsPopover).toBeVisible();
  await expect(toolsPopover.getByRole("group", { name: "봉 주기" })).toHaveCount(0);
  await expect(compactButton).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(toolsPopover).toHaveCount(0);

  await pickChartPeriod(page, "주");
  await expect(cell(page)).toHaveAttribute("aria-label", / 주$/);
  await expect(compactButton).toHaveText("주");
});

test("차트 두 개의 머리 봉 주기는 서로 독립적으로 바뀌고 상대 차트의 주기·버튼은 그대로다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  seedTwoCanvasCharts(scenario);
  await openChart(page);
  const first = cell(page, 1);
  const second = cell(page, 2);
  await expect(first).toHaveAttribute("aria-busy", "false");
  await expect(second).toHaveAttribute("aria-busy", "false");

  const firstPeriods = chartPeriods(page, 1);
  const secondPeriods = chartPeriods(page, 2);
  await expect(firstPeriods.getByRole("button", { name: "일", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(firstPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveText("3분");
  await expect(firstPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(secondPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(secondPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveText("3분");

  await firstPeriods.getByRole("button", { name: "주", exact: true }).click();
  await expect(first).toHaveAttribute("aria-label", / 주$/);
  await expect(firstPeriods.getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(firstPeriods.getByRole("button", { name: "일", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(second).toHaveAttribute("aria-label", / 3분$/);
  await expect(secondPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(secondPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveText("3분");
  await expect(secondPeriods.getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "false");

  await secondPeriods.getByRole("button", { name: "월", exact: true }).click();
  await expect(second).toHaveAttribute("aria-label", / 월$/);
  await expect(secondPeriods.getByRole("button", { name: "월", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(secondPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveText("3분");
  await expect(secondPeriods.getByRole("button", { name: "분봉", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(first).toHaveAttribute("aria-label", / 주$/);
  await expect(firstPeriods.getByRole("button", { name: "주", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(firstPeriods.getByRole("button", { name: "월", exact: true })).toHaveAttribute("aria-pressed", "false");
});

for (const mode of ["dock", "canvas"] as const) {
  const headHeight = 40;
  test(`${mode} 차트 머리는 660·640·480·360·300px 일반과 과거 보기에서 높이 ${headHeight}px을 지키고 잘리거나 겹치지 않는다`, async ({ page, scenario }) => {
    await page.clock.setFixedTime(new Date("2026-11-04T06:00:00Z"));
    if (mode === "dock") seedDock(scenario, "D");
    else seedCanvas(scenario, "D", false);

    await openChart(page);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const frame = chartFrame(page);
    const header = mode === "dock" ? frame.locator(".tabbed-head-line") : windowHeaderById(page, "cell-0");
    const resize = (width: number) => (mode === "dock" ? resizeDockChart(page, width) : resizeCanvasWindow(page, "cell-0", width));

    for (const width of [660, ...WIDTHS]) {
      await resize(width);
      if (width < EXPANDED_MIN_WIDTH[mode]) await expect(chartPeriods(page)).toHaveAttribute("data-compact", "");
      else await expect(chartPeriods(page)).not.toHaveAttribute("data-compact", "");
      if (width < 360) await expect(frame.getByTestId("chart-head-more")).toBeVisible();
      else await expect(frame.getByTestId("chart-head-more")).toHaveCount(0);
      await expectHeaderGeometry(page, header, HEAD_WORD_SELECTORS, headHeight, `${mode} 일반 ${width}px 이름과 값`);
      await expectHeaderGeometry(page, header, HEAD_ACTION_SELECTORS, headHeight, `${mode} 일반 ${width}px 단추`);
    }

    await resize(880);
    await enterPastView(page, scenario);

    for (const width of [880, 760, ...WIDTHS]) {
      await resize(width);
      await expect(frame.locator("[data-jump-chip]")).toBeVisible();
      if (width < PAST_VIEW_EXPANDED_MIN_WIDTH[mode]) await expect(chartPeriods(page)).toHaveAttribute("data-compact", "");
      else await expect(chartPeriods(page)).not.toHaveAttribute("data-compact", "");
      if (width < 360) await expect(frame.getByTestId("chart-head-more")).toBeVisible();
      else await expect(frame.getByTestId("chart-head-more")).toHaveCount(0);
      await expectHeaderGeometry(page, header, [...HEAD_WORD_SELECTORS, ...HEAD_ACTION_SELECTORS], headHeight, `${mode} 과거보기 ${width}px`);
    }
  });
}

for (const mode of ["dock", "canvas"] as const) {
  test(`과거 보기 ${mode} 차트 창은 ${PAST_VIEW_TITLE_WIDTHS[mode].join("·")}px에서 제목의 종목명 전체와 가격, 등락률을 보인다`, async ({ page, scenario }) => {
    await page.clock.setFixedTime(new Date("2026-11-04T06:00:00Z"));
    if (mode === "dock") seedDock(scenario, "D");
    else seedCanvas(scenario, "D", false);
    await openChart(page);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await enterPastView(page, scenario);

    for (const width of PAST_VIEW_TITLE_WIDTHS[mode]) {
      await (mode === "dock" ? resizeDockChart(page, width) : resizeCanvasWindow(page, "cell-0", width));
      const read = () => headWords(chartPriceRow(page));
      await expect.poll(async () => {
        const { visible, cut, nameOverflow } = await read();
        return {
          price: visible.includes("195,100"),
          rate: visible.some((word) => word.endsWith("2.69%")),
          cut,
          nameClipped: nameOverflow > 0,
        };
      }, `${mode} ${width}px 제목`).toEqual({ price: true, rate: true, cut: [], nameClipped: false });
      const expanded = width >= PAST_VIEW_EXPANDED_MIN_WIDTH[mode];
      await expect(chartPeriods(page).getByRole("button")).toHaveCount(expanded ? 6 : 1);
      const { frameWidth, rowWidth, nameWidth, nameOverflow, visible, widths } = await read();
      console.log("past-view-title", JSON.stringify({ mode, periods: expanded ? "expanded" : "compact", frameWidth, rowWidth, nameWidth, nameOverflow, visible, widths }));
    }
  });
}

test("920px 차트 창에서 주기·분기·과거 보기·실시간 복귀·종목 전환을 거쳐도 9개 버튼 x 좌표가 0.5px 이내로 고정되고 과거 보기 칩은 제목 뒤에 놓인다", async ({ page, scenario }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-11-04T06:00:00Z"));
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  seedCanvas(scenario, "3m", false);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const frame = canvasWindow(page, "cell-0");
  await resizeCanvasWindow(page, "cell-0", 920);

  const periods = chartPeriods(page);
  const minuteBtn = periods.getByRole("button", { name: "분봉", exact: true });
  const replay = frame.getByTestId("chart-replay-toggle");
  const calendar = frame.getByRole("button", { name: "과거 날짜 선택", exact: true });
  const settings = frame.getByRole("button", { name: "지표·설정", exact: true });

  await expect(replay).toBeVisible();
  await expect(calendar).toBeVisible();
  await expect(settings).toBeVisible();

  const keys = ["분", "일", "주", "월", "분기", "년", "⏱", "📅", "⚙"] as const;
  const readXs = async (): Promise<Record<(typeof keys)[number], number>> => {
    const frameX = (await boxOf(frame)).x;
    const entries: Record<string, number> = {
      "분": (await boxOf(minuteBtn)).x - frameX,
      "⏱": (await boxOf(replay)).x - frameX,
      "📅": (await boxOf(calendar)).x - frameX,
      "⚙": (await boxOf(settings)).x - frameX,
    };
    for (const label of CALENDAR_LABELS) {
      entries[label] = (await boxOf(periods.getByRole("button", { name: label, exact: true }))).x - frameX;
    }
    return entries as Record<(typeof keys)[number], number>;
  };

  const baseline = await readXs();
  const rows: { step: string; xs: Record<(typeof keys)[number], number> }[] = [{ step: "3분 (기준)", xs: baseline }];
  const recordAndAssert = async (step: string) => {
    const current = await readXs();
    rows.push({ step, xs: current });
    for (const k of keys) {
      expect(Math.abs(current[k] - baseline[k]), `${step} · ${k} 버튼 x 좌표`).toBeLessThan(0.5);
    }
  };

  await minuteBtn.click();
  const minuteMenu = page.getByRole("menu", { name: "분봉", exact: true });
  await minuteMenu.getByRole("menuitemradio", { name: "240분", exact: true }).click();
  await expect(minuteBtn).toHaveText("240분");
  expect(await minuteBtn.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await recordAndAssert("240분");

  await minuteBtn.click();
  await page.getByRole("menu", { name: "분봉", exact: true }).getByRole("menuitemradio", { name: "60분", exact: true }).click();
  await expect(minuteBtn).toHaveText("60분");
  expect(await minuteBtn.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await recordAndAssert("60분");

  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(replay).toHaveAttribute("aria-disabled", "true");
  await expect(calendar).not.toHaveAttribute("aria-disabled", "true");
  await expect(minuteBtn).toHaveText("60분");
  await recordAndAssert("일");

  await periods.getByRole("button", { name: "주", exact: true }).click();
  await expect(replay).toHaveAttribute("aria-disabled", "true");
  await expect(calendar).toHaveAttribute("aria-disabled", "true");
  await recordAndAssert("주");

  await periods.getByRole("button", { name: "분기", exact: true }).click();
  await expect(periods.getByRole("button", { name: "분기", exact: true })).toHaveAttribute("aria-pressed", "true");
  await recordAndAssert("분기");

  await periods.getByRole("button", { name: "년", exact: true }).click();
  await expect(calendar).toHaveAttribute("aria-disabled", "true");
  await recordAndAssert("년");

  await periods.getByRole("button", { name: "일", exact: true }).click();
  await enterPastView(page, scenario);
  await expect(periods).not.toHaveAttribute("data-compact", "");
  await expect(calendar).toHaveAttribute("aria-pressed", "true");
  const titleBox = await boxOf(frame.locator("[data-legend-head]").getByRole("heading"));
  const chipBox = await boxOf(frame.locator("[data-jump-chip]"));
  const periodsBox = await boxOf(periods);
  expect(chipBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width - 1);
  expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(periodsBox.x + 1);
  await recordAndAssert("일봉 과거 보기");

  await mkdir(SCREENS, { recursive: true });
  const pastViewShot = path.join(SCREENS, "chart-head-past-view-920.png");
  await frame.screenshot({ path: pastViewShot });
  await testInfo.attach("chart-head-past-view-920", { path: pastViewShot, contentType: "image/png" });

  await frame.locator("[data-jump-live]").click();
  await expect(frame.locator("[data-jump-chip]")).toHaveCount(0);
  await expect(calendar).toHaveAttribute("aria-pressed", "false");
  await recordAndAssert("실시간 복귀");

  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("0000D0");
  await dialog.getByRole("option").filter({ hasText: "0000D0" }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", /TIGER 엔비디아/);
  await recordAndAssert("종목 전환(긴 이름)");

  console.log("CHART_HEAD_920_X_COORDS=" + JSON.stringify(rows));
});

test("도킹 차트에서도 주기 전환·과거 보기 진입 시 모든 버튼 x 좌표가 고정되고 좁은 창에서 콤팩트 주기 버튼이 ⋯ 왼쪽에 놓인다", async ({ page, scenario }) => {
  await page.clock.setFixedTime(new Date("2026-11-04T06:00:00Z"));
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  seedDock(scenario, "3m");
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const frame = chartFrame(page);
  const periods = chartPeriods(page);
  const minuteBtn = periods.getByRole("button", { name: "분봉", exact: true });
  const replay = frame.getByTestId("chart-replay-toggle");
  const calendar = frame.getByRole("button", { name: "과거 날짜 선택", exact: true });
  const settings = frame.getByRole("button", { name: "지표·설정", exact: true });

  await expect(replay).toBeVisible();
  await expect(calendar).toBeVisible();

  const allLabels = ["분", ...CALENDAR_LABELS, "⏱", "📅", "⚙"] as const;
  const readXs = async () => {
    const entries: Record<string, number> = {
      "분": (await boxOf(minuteBtn)).x,
      "⏱": (await boxOf(replay)).x,
      "📅": (await boxOf(calendar)).x,
      "⚙": (await boxOf(settings)).x,
    };
    for (const label of CALENDAR_LABELS) {
      entries[label] = (await boxOf(periods.getByRole("button", { name: label, exact: true }))).x;
    }
    return entries;
  };
  const expectSameXs = (actual: Record<string, number>, baseline: Record<string, number>, step: string) => {
    for (const label of allLabels) {
      expect(Math.abs(actual[label]! - baseline[label]!), `${step} ${label} 버튼 x 좌표`).toBeLessThan(0.5);
    }
  };

  const baseline = await readXs();

  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(replay).toHaveAttribute("aria-disabled", "true");
  await expect(calendar).not.toHaveAttribute("aria-disabled", "true");
  expectSameXs(await readXs(), baseline, "일봉 전환");

  await periods.getByRole("button", { name: "주", exact: true }).click();
  await expect(replay).toHaveAttribute("aria-disabled", "true");
  await expect(calendar).toHaveAttribute("aria-disabled", "true");
  expectSameXs(await readXs(), baseline, "주봉 전환");

  await minuteBtn.click();
  await expect(replay).not.toHaveAttribute("aria-disabled", "true");
  await expect(calendar).not.toHaveAttribute("aria-disabled", "true");
  expectSameXs(await readXs(), baseline, "분봉 복귀");

  await periods.getByRole("button", { name: "일", exact: true }).click();
  await enterPastView(page, scenario);
  await expect(periods).not.toHaveAttribute("data-compact", "");
  await expect(calendar).toHaveAttribute("aria-pressed", "true");
  expectSameXs(await readXs(), baseline, "과거 보기 진입");

  await periods.getByRole("button", { name: "주", exact: true }).click();
  await expect(frame.locator(".chart-jump-chip")).toHaveCount(0);
  await resizeDockChart(page, 340);
  await expect(periods).toHaveAttribute("data-compact", "");
  const compactButton = periods.getByRole("button");
  const more = frame.getByTestId("chart-head-more");
  await expect(more).toBeVisible();
  const compactBox = await boxOf(compactButton);
  const moreBox = await boxOf(more);
  expect(compactBox.x + compactBox.width).toBeLessThanOrEqual(moreBox.x + 1);
  const weekRight = compactBox.x + compactBox.width;

  await compactButton.click();
  const menu = page.getByRole("menu", { name: "봉 주기", exact: true });
  await menu.getByRole("menuitemradio", { name: "3분", exact: true }).click();
  await expect(more).toBeVisible();
  const minuteRight = await boxOf(compactButton).then((b) => b.x + b.width);
  expect(Math.abs(minuteRight - weekRight)).toBeLessThanOrEqual(0.5);
});

test("봉 주기 글자에 마우스를 올리면 옆 아이콘 단추처럼 동그라미가 밑에 깔린다", async ({ page, scenario }) => {
  seedDock(scenario);
  await openChart(page);
  const periods = chartPeriods(page);
  const buttons = [chartFrame(page).getByRole("button", { name: "지표·설정", exact: true }), periods.getByRole("button", { name: "분봉", exact: true }), periods.getByRole("button", { name: "주", exact: true })];
  for (const button of buttons) {
    await button.hover();
    await expect.poll(() => button.evaluate((element) => {
      const actions = element.closest(".window-actions")!;
      const plate = getComputedStyle(actions, "::before");
      const box = element.getBoundingClientRect();
      const center = actions.getBoundingClientRect().left + Number.parseFloat(plate.left) + Number.parseFloat(plate.width) / 2;
      return plate.opacity === "1" && Math.abs(center - (box.left + box.width / 2)) < 1;
    })).toBe(true);
    expect(await button.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  }
});
