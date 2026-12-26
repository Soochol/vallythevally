import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { installChartProbe } from "./chart-probe";
import { seedReplayScenario } from "./replay-tick-fixture";
import { canvasWindow, cell, chartOf, chartPeriods, DEFAULT_LAYOUT_ID, expect, openChart, type Scenario, test } from "./harness";
import { chartPriceRow } from "./chart-head";
import { chartReplayBar, chartReplayToggle } from "./book-replay-seed";
import { addDialog, detailRegion, openAdd, rightPanel, openSettingsFromLegend } from "./indicator-ui";
import { tokenColor } from "./window-probes";

test.use({ clockStart: "20261109100000", viewport: { width: 1000, height: 800 } });

const PROPOSAL_WIDTH = 759;
const OHLC_LINE_HEIGHT = 14;
const PANEL_ROW_HEIGHT = 18;
const PRICE_PANE_ROW_HEIGHT = 20;
const OHLC_BOTTOM_IN_PANE = 18;
const PANEL_LEGEND_BOTTOM_IN_PANE = 22;
const DENSITIES = ["nano", "micro", "ultra", "compact", "normal", "spacious"] as const;
const WIDTHS = [640, 480, 300] as const;

const ma = (id: string, period: number, color: string, method: "sma" | "ema" = "sma") =>
  ({ id, spec: { kind: "ma", method, period }, panel: "price", visible: true, style: { colors: [color], width: 1 } });
const VOLUME = { id: "vol", spec: { kind: "volume", maPeriod: null }, panel: "p-volume", visible: true, style: { colors: ["ind-4"], width: 1 } };

function seedChart(scenario: Scenario, width: number) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = {
    id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D",
    chartSettings: {
      v: 2,
      style: "candle",
      scale: "normal",
      indicators: [ma("m5", 5, "ind-1"), ma("m20", 20, "ind-2"), ma("e60", 60, "ind-3", "ema"), VOLUME],
      panels: [{ id: "p-volume", stretch: 0.3 }],
      compare: [],
    },
  } as LayoutWindow;
  scenario.documents.saveLayout({
    ...layout,
    windows: [chart],
    placement: { v: 1, dock: null, canvas: { rects: { "cell-0": { x: 0.02, y: 0.02, w: width / 1000, h: 0.9 } }, order: ["cell-0"] } },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

async function openSeeded(page: Page, scenario: Scenario, width = PROPOSAL_WIDTH, density?: string) {
  seedChart(scenario, width);
  if (density) await page.addInitScript((value) => localStorage.setItem("vally.density", value), density);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartPriceRow(page)).toBeVisible();
  await expect(cell(page).locator("[data-indicator-fold]")).toBeVisible();
}

interface Box { x: number; y: number; width: number; height: number }

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소입니다");
  return box;
}

const legendRoot = (page: Page) => cell(page).locator(".chart-legend");
const ohlcLine = (page: Page) => legendRoot(page).locator("[data-ohlc]");
const priceRow = (page: Page) => chartPriceRow(page);
const indicatorRow = (page: Page, id: string) => cell(page).locator(`[data-indicator-row="${id}"]`);
const foldButton = (page: Page) => cell(page).locator("[data-indicator-fold]");

async function expandIfFolded(page: Page) {
  const fold = foldButton(page);
  if ((await fold.getAttribute("aria-expanded")) === "false") await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
}

test("범례의 OHLC·지표 줄·접기 단추는 모두 같은 x에서 시작한다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await expandIfFolded(page);
  const first = await boxOf(ohlcLine(page));
  const maGroup = cell(page).locator('[data-indicator-group="ma:sma"]');
  const lines = [maGroup, indicatorRow(page, "e60"), indicatorRow(page, "vol"), foldButton(page)];
  for (const line of lines) {
    await expect(line).toBeVisible();
    expect(Math.abs((await boxOf(line)).x - first.x), "왼쪽 줄 x 차이").toBeLessThanOrEqual(1);
  }
  const frame = await boxOf(canvasWindow(page, "cell-0"));
  expect(first.x - frame.x).toBeGreaterThanOrEqual(12);
  expect(first.x - frame.x).toBeLessThanOrEqual(frame.width / 4);
});

test("단순 이동평균 여러 개는 한 줄('이동평균 5 20')로 묶이고 지수 이동평균은 단독 줄('이동평균 지수 60')로 읽는다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await expandIfFolded(page);
  const maGroup = cell(page).locator('[data-indicator-group="ma:sma"]');
  await expect(maGroup).toBeVisible();
  await expect(maGroup).toContainText("이동평균");
  await expect(maGroup.locator("[data-indicator-group-item]")).toHaveText(["5", "20"]);
  await expect(maGroup).not.toContainText("단순");
  await expect(indicatorRow(page, "e60")).toContainText(/^이동평균 지수 60/);
});

test("묶인 이동평균 줄은 차트에 포인터를 올리면 기간 숫자 뒤에 선마다 값을 선 색으로 보이고, 기간 숫자는 움직이지 않는다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await expandIfFolded(page);
  const maGroup = cell(page).locator('[data-indicator-group="ma:sma"]');
  const items = maGroup.locator("[data-indicator-group-item]");
  const values = maGroup.locator("[data-indicator-group-value]");
  const colorsOf = (locator: Locator) => locator.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color));

  await page.mouse.move(2, 2);
  await expect(chartOf(cell(page))).toHaveAttribute("data-chart-hover", "false");
  await expect(values).toHaveCount(2);
  await expect(values.first()).toBeHidden();
  const lastItemBefore = await boxOf(items.last());

  const chart = await boxOf(chartOf(cell(page)));
  await page.mouse.move(chart.x + chart.width * 0.5, chart.y + chart.height * 0.5);
  await expect(chartOf(cell(page))).toHaveAttribute("data-chart-hover", "true");
  await expect(values).toHaveText([/^\d[\d,]*$/, /^\d[\d,]*$/]);
  for (const value of await values.all()) await expect(value).toBeVisible();
  expect(await colorsOf(values)).toEqual(await colorsOf(items));
  expect(Math.abs((await boxOf(items.last())).x - lastItemBefore.x), "마지막 기간 숫자 x 차이").toBeLessThanOrEqual(1);
  expect((await boxOf(values.first())).x).toBeGreaterThanOrEqual(lastItemBefore.x + lastItemBefore.width);
});

interface LegendExtents { ohlcBottomInPane: number; panelLegendBottomInPane: number }

const measureLegendExtents = (page: Page) => page.evaluate<LegendExtents>(() => {
  const { chart } = window.chartProbe;
  const pricePaneTop = chart.panes()[0]!.getHTMLElement()!.getBoundingClientRect().top;
  const volumePaneTop = chart.panes()[1]!.getHTMLElement()!.getBoundingClientRect().top;
  const ohlc = document.querySelector<HTMLElement>(".chart-legend [data-ohlc-line]")!.getBoundingClientRect();
  const volume = document.querySelector<HTMLElement>('[data-indicator-row="vol"]')!.getBoundingClientRect();
  return { ohlcBottomInPane: ohlc.bottom - pricePaneTop, panelLegendBottomInPane: volume.bottom - volumePaneTop };
});

for (const density of DENSITIES) {
  test(`${density} 밀도에서 시·고·저·종 줄 ${OHLC_LINE_HEIGHT}px, 아래 패널 지표 줄 ${PANEL_ROW_HEIGHT}px로 가격축 위 여백의 기준이 변경 전과 같고 위 패널 지표 줄은 ${PRICE_PANE_ROW_HEIGHT}px다`, async ({ page, scenario }) => {
    await page.addInitScript(installChartProbe);
    await openSeeded(page, scenario, PROPOSAL_WIDTH, density);
    await expandIfFolded(page);
    const heights = async (locator: Locator) => (await boxOf(locator)).height;
    expect(await heights(ohlcLine(page)), "시·고·저·종 줄 높이").toBeCloseTo(OHLC_LINE_HEIGHT, 0);
    expect(await heights(indicatorRow(page, "vol")), "아래 패널 지표 줄 높이").toBeCloseTo(PANEL_ROW_HEIGHT, 0);
    const maGroup = cell(page).locator('[data-indicator-group="ma:sma"]');
    for (const row of [maGroup, indicatorRow(page, "e60")]) expect(await heights(row), "위 패널 지표 줄 높이").toBeCloseTo(PRICE_PANE_ROW_HEIGHT, 0);
    const boxes: Box[] = [];
    for (const row of [ohlcLine(page), maGroup, indicatorRow(page, "e60")]) boxes.push(await boxOf(row));
    for (const [index, box] of boxes.entries()) {
      const previous = boxes[index - 1];
      if (previous) expect(box.y, `${index}번째 줄이 앞줄과 겹침`).toBeGreaterThanOrEqual(previous.y + previous.height - 1);
    }
    for (const box of boxes.slice(1)) expect(Math.abs(box.x - boxes[0]!.x)).toBeLessThanOrEqual(1);
    const extents = await measureLegendExtents(page);
    expect(extents.ohlcBottomInPane, "가격 pane 위에서 시·고·저·종 줄 아래 끝까지(가격축 위 여백의 기준)").toBeCloseTo(OHLC_BOTTOM_IN_PANE, 0);
    expect(extents.panelLegendBottomInPane, "아래 패널 위에서 지표 줄 아래 끝까지(그 패널 위 여백의 기준)").toBeCloseTo(PANEL_LEGEND_BOTTOM_IN_PANE, 0);
  });
}

test("접기 단추는 '지표 3개 접기'로 읽고 누르면 '지표 3개 펼치기'로 바뀐다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await expandIfFolded(page);
  const fold = foldButton(page);
  await expect(fold).toHaveText(/^지표 3개 접기/);
  await fold.click();
  await expect(fold).toHaveText(/^지표 3개 펼치기/);
  await expect(indicatorRow(page, "m5")).toBeHidden();
  await fold.click();
  await expect(fold).toHaveText(/^지표 3개 접기/);
});

test(`${PROPOSAL_WIDTH}px 창에서 '조회 값' 표시가 잘리지 않는다`, async ({ page, scenario }) => {
  await openSeeded(page, scenario, PROPOSAL_WIDTH);
  const pill = priceRow(page).getByText("조회 값", { exact: true });
  await expect(pill).toBeVisible();
  const row = await boxOf(priceRow(page));
  const pillBox = await boxOf(pill);
  expect(pillBox.x).toBeGreaterThanOrEqual(row.x - 0.5);
  expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  const clipped = await priceRow(page).evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(clipped).toBeLessThanOrEqual(0);
  const textClipped = await pill.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(textClipped).toBeLessThanOrEqual(0);
});

const FITTED_NAME_WIDTH = 475;

test("좁은 창에서는 '조회 값' 표시를 통째로 숨기고 종목명을 자르지 않는다", async ({ page, scenario }) => {
  await openSeeded(page, scenario, FITTED_NAME_WIDTH);
  const pill = priceRow(page).getByText("조회 값", { exact: true });
  await expect.poll(() => pill.evaluate((element) => element.getBoundingClientRect().top - element.parentElement!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(-0.5);
  const name = page.locator("[data-canvas-window]").first().locator("[data-legend-head]").getByRole("heading");
  const cut = await name.evaluate((element) => [element, ...element.querySelectorAll("*:not(.sr-only)")].filter((node) => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== "visible").map((node) => `${node.className}: ${node.textContent} ${node.scrollWidth}/${node.clientWidth}`));
  expect(cut).toEqual([]);
});

async function openIndicatorList(page: Page): Promise<Locator> {
  await cell(page).focus();
  return openAdd(page);
}

test("지표 더하기의 종목 비교는 검색 칸 옆 글자 단추이고 키보드 안내 줄은 없으며 키 동작은 그대로다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const dialog = await openIndicatorList(page);
  await expect(dialog.getByRole("button", { name: "종목 비교", exact: true })).toHaveClass(/win-text-btn/);
  await expect(dialog.locator(".ui-seg")).toHaveCount(0);
  await expect(dialog.locator(".ia-hints")).toHaveCount(0);
  await expect(dialog.locator("kbd")).toHaveCount(0);
  await expect(dialog.getByText("고르기", { exact: true })).toHaveCount(0);
  const input = dialog.getByRole("combobox", { name: "지표·비교 찾기" });
  await input.fill("이동평균");
  const option = dialog.getByRole("option", { name: "이동평균", exact: true });
  await expect(option).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowDown");
  await input.press("ArrowUp");
  await expect(option).toHaveAttribute("aria-selected", "true");
  await input.press("Escape");
  await expect(addDialog(page)).toBeHidden();
});

test("차트 설정 패널의 지표·차트 설정 탭은 plain 선택 묶음이고 선택된 탭만 올라온 면이다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  const panel = rightPanel(page);
  const tabs = panel.getByRole("tablist", { name: "차트 설정 패널" });
  await expect(tabs).toHaveAttribute("data-variant", "plain");
  const selected = tabs.getByRole("tab", { selected: true });
  const idle = tabs.getByRole("tab", { selected: false });
  await expect(selected).toHaveClass(/ui-seg-item/);
  const surface = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await surface(selected)).not.toBe(await surface(idle));
  expect(await surface(tabs)).not.toBe("rgba(0, 0, 0, 0)");
});

test("이동평균 기간 단추는 TextButton pressed에 작은 색 점이고 누르면 선이 켜지고 꺼진다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const dialog = await openIndicatorList(page);
  await dialog.getByRole("combobox", { name: "지표·비교 찾기" }).fill("이동평균");
  const group = dialog.getByRole("group", { name: "이동평균 기간" });
  await expect(group).toBeVisible();
  const pressed = group.getByRole("button", { name: "이동평균 5", exact: true });
  await expect(pressed).toHaveAttribute("aria-pressed", "true");
  await expect(pressed).toHaveClass(/win-text-btn/);
  await expect(pressed.locator(".ia-ma-dot")).toHaveCount(1);
  const dot = await boxOf(pressed.locator(".ia-ma-dot"));
  expect(dot.width).toBeLessThanOrEqual(8);
  expect(dot.height).toBeLessThanOrEqual(8);
  const idle = group.getByRole("button", { name: "이동평균 10", exact: true });
  await expect(idle).toHaveAttribute("aria-pressed", "false");
  await expect(idle.locator(".ia-ma-dot")).toHaveCount(0);
  await expect(idle).toHaveClass(/win-text-btn/);
  await idle.click();
  await expect(idle).toHaveAttribute("aria-pressed", "true");
  await expect(idle.locator(".ia-ma-dot")).toHaveCount(1);
  await expect(indicatorRow(page, "ma-10")).toHaveCount(0);
  await idle.click();
  await expect(idle).toHaveAttribute("aria-pressed", "false");
});

test("이동평균 설정 화면의 기간 단추와 단순·지수 선택은 plain이다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await openSettingsFromLegend(page, cell(page).getByRole("button", { name: "이동평균 설정 열기", exact: true }));
  const detail = detailRegion(page, "이동평균 설정");
  await expect(detail).toBeVisible();
  const group = detail.getByRole("group", { name: "이동평균 기간" });
  await expect(group.getByRole("button", { name: "이동평균 5", exact: true })).toHaveClass(/win-text-btn/);
  await expect(group.getByRole("button", { name: "이동평균 5", exact: true }).locator(".ia-ma-dot")).toHaveCount(1);
  const method = detail.locator('[data-ma-line="m5"] .ui-seg').first();
  await expect(method).toHaveAttribute("data-variant", "plain");
  await expect(method.getByRole("button", { name: "단순", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("차트 설정 탭과 봉 모양 선택 단추는 plain이다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await cell(page).focus();
  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  const panel = rightPanel(page);
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  const shape = panel.locator(".ui-seg").and(panel.getByRole("group", { name: "봉 모양", exact: true }));
  await expect(shape).toHaveAttribute("data-variant", "plain");
  const tracks = await panel.locator(".ui-seg").evaluateAll((elements) => elements.map((element) => element.getAttribute("data-variant")));
  expect(tracks.length).toBeGreaterThan(1);
  expect(tracks.every((variant) => variant === "plain")).toBe(true);
});

async function openRightPanel(page: Page): Promise<Locator> {
  await cell(page).focus();
  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  const panel = rightPanel(page);
  await expect(panel).toBeVisible();
  return panel;
}

const colorOf = (page: Page, variable: string) => page.evaluate((name) => {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${name})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}, variable);

const surfaceOf = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);

test("차트 설정 패널 바탕은 popover와 같은 --overlay 면이고 탭의 개수는 배지 없이 '지표 4'로 읽는다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const panel = await openRightPanel(page);
  expect(await surfaceOf(panel)).toBe(await colorOf(page, "--overlay"));
  const tab = panel.getByRole("tab", { name: "지표 4", exact: true });
  await expect(tab).toBeVisible();
  await expect(tab).toHaveText("지표 4");
  await expect(panel.locator(".crp-count")).toHaveCount(0);
});

test("'종목 비교'는 검색 칸 오른쪽의 같은 줄 글자 단추이고 누르면 비교 목록으로, 다시 누르면 지표 목록으로 돌아온다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const panel = await openRightPanel(page);
  const search = await boxOf(panel.locator(".pop-search"));
  const compare = panel.getByRole("button", { name: "종목 비교", exact: true });
  await expect(compare).toHaveClass(/win-text-btn/);
  await expect(compare).toHaveAttribute("aria-pressed", "false");
  const button = await boxOf(compare);
  expect(button.x, "검색 칸 오른쪽").toBeGreaterThanOrEqual(search.x + search.width - 0.5);
  expect(Math.abs(button.y + button.height / 2 - (search.y + search.height / 2)), "같은 줄").toBeLessThanOrEqual(1);
  await expect(panel.getByRole("group", { name: "더할 것" })).toHaveCount(0);
  await compare.click();
  await expect(compare).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("listbox", { name: "비교 종목" })).toBeVisible();
  await compare.click();
  await expect(compare).toHaveAttribute("aria-pressed", "false");
  await expect(panel.getByRole("listbox", { name: "지표 종류" })).toBeVisible();
});

test("지표 목록의 이동평균 줄은 배경이 없고 값은 숫자 단추, 분봉 표지는 무채색 win-tag이다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const panel = await openRightPanel(page);
  const maRow = panel.getByRole("option", { name: "이동평균", exact: true });
  await expect(maRow).toBeVisible();
  expect(await surfaceOf(maRow), "처음엔 현재 줄 강조가 없다").toBe("rgba(0, 0, 0, 0)");
  await expect(panel.getByRole("button", { name: "이동평균 설정", exact: true })).toHaveCount(0);
  const number = panel.getByRole("button", { name: "이동평균 5 기간", exact: true });
  await expect(number).toHaveText("5");
  expect(await surfaceOf(number), "숫자 단추는 옅은 면이 있다").toBe(await colorOf(page, "--hover"));
  await expect(panel.locator(".ui-badge")).toHaveCount(0);
  const tag = panel.locator(".ia-list .win-tag").first();
  await tag.scrollIntoViewIfNeeded();
  await expect(tag).toHaveText("분봉");
  expect(await surfaceOf(tag)).toBe(await colorOf(page, "--raised"));
  const input = panel.getByRole("combobox", { name: "지표·비교 찾기" });
  await input.press("ArrowDown");
  const current = panel.locator(".ia-row[data-current]");
  await expect(current).toHaveCount(1);
  expect(await surfaceOf(current), "방향키로 고른 줄은 강조된다").toBe(await colorOf(page, "--hover"));
});

test("이동평균 기간 단추의 왼쪽은 줄 글자와 같은 x이고 고른 단추의 면은 패널 바탕과 다르다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const panel = await openRightPanel(page);
  const rowText = await boxOf(panel.getByRole("option", { name: "이동평균", exact: true }).locator("> span").first());
  const group = panel.getByRole("group", { name: "이동평균 기간" });
  const first = await boxOf(group.getByRole("button").first());
  expect(Math.abs(first.x - rowText.x), "기간 단추 왼쪽과 줄 글자").toBeLessThanOrEqual(1);
  const pressed = group.getByRole("button", { name: "이동평균 5", exact: true });
  const idle = group.getByRole("button", { name: "이동평균 10", exact: true });
  const panelFace = await surfaceOf(panel);
  expect(await surfaceOf(pressed)).toBe(await colorOf(page, "--raised"));
  expect(await surfaceOf(pressed)).not.toBe(panelFace);
  expect(await surfaceOf(idle)).not.toBe(await surfaceOf(pressed));
  expect(await surfaceOf(idle)).not.toBe(panelFace);
});

test("차트 설정 탭은 설명 줄 없이 놓이고 바닥은 '기본값 복원'과 '모든 일봉에 적용'이 한 줄이며 적용 범위는 title에 있다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const panel = await openRightPanel(page);
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  const region = panel.getByRole("region", { name: "차트 설정", exact: true });
  await expect(region).toBeVisible();
  await expect(region.locator(".cs-note")).toHaveCount(0);
  const footer = panel.locator(".cs-compact-layout .pop-frame-foot");
  const reset = footer.getByRole("button", { name: "기본값 복원", exact: true });
  const apply = footer.getByRole("button", { name: "모든 일봉에 적용", exact: true });
  await expect(reset).toHaveClass(/win-text-btn/);
  const resetBox = await boxOf(reset);
  const applyBox = await boxOf(apply);
  expect(Math.abs(resetBox.y + resetBox.height / 2 - (applyBox.y + applyBox.height / 2)), "한 줄").toBeLessThanOrEqual(1);
  expect(resetBox.x + resetBox.width, "기본값 복원이 왼쪽").toBeLessThanOrEqual(applyBox.x);
  await expect(footer.locator(".cs-foot")).toHaveCount(0);
  await expect(apply).toHaveAttribute("title", /모든 차트의 일봉에 적용/);
  expect(await surfaceOf(footer)).toBe(await colorOf(page, "--hover"));
});

test("지표 접기 단추의 화살표는 ChevronIcon이고 접힘·펼침에 따라 뒤집힌다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await expandIfFolded(page);
  const fold = foldButton(page);
  await expect(fold).toHaveText("지표 3개 접기");
  const caret = fold.locator("[data-fold-caret]");
  await expect(caret.locator("svg")).toHaveCount(1);
  await expect(caret).toHaveAttribute("data-fold-caret", "up");
  const transformOf = () => caret.evaluate((element) => getComputedStyle(element).transform);
  expect(await transformOf()).not.toBe("none");
  await fold.click();
  await expect(fold).toHaveText("지표 3개 펼치기");
  await expect(caret).toHaveAttribute("data-fold-caret", "down");
  expect(await transformOf()).toBe("none");
});

test("과거 날짜 달력은 공용 틀(달 제목·이전/다음·바닥 안내와 오늘로)에 날짜 칸이 그대로다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await cell(page).focus();
  await page.keyboard.press("Alt+Shift+KeyG");
  const calendar = page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
  await expect(calendar).toBeVisible();
  await expect(calendar.locator(".pop-frame")).toHaveCount(1);
  await expect(calendar.locator(".pop-frame-title")).toHaveText(/^\d{4}년 \d{1,2}월$/);
  await expect(calendar.getByRole("button", { name: "이전 달", exact: true })).toBeVisible();
  await expect(calendar.getByRole("button", { name: "다음 달", exact: true })).toBeVisible();
  await expect(calendar.locator(".pop-frame-foot")).toContainText("주말·미래 선택 불가");
  const today = calendar.locator("[data-jump-cal-today]");
  await expect(today).toHaveText("오늘(실시간)");
  await expect(today).toHaveClass(/win-text-btn/);
  const days = await calendar.locator("[data-date]").evaluateAll((elements) => elements.map((element) => element.getAttribute("data-date")));
  expect(days.length).toBeGreaterThanOrEqual(28);
  const weekdays = await calendar.locator(".chart-jump-cal-dow").allTextContents();
  expect(weekdays).toHaveLength(7);
  const frame = await boxOf(calendar);
  const foot = await boxOf(calendar.locator(".pop-frame-foot"));
  expect(foot.x).toBeGreaterThanOrEqual(frame.x - 1);
  expect(foot.x + foot.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
});

test("차트 우클릭 메뉴는 공용 틀의 머리(가격·시각)에 항목과 단축키가 이전과 같다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  const chart = cell(page).locator("[data-bar-count]");
  const box = await boxOf(chart);
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4, { button: "right" });
  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveClass(/ui-menu-framed/);
  await expect(menu.locator(".pop-frame-title")).toHaveText(/^[\d,]+$/);
  await expect(menu.locator(".pop-frame-aside")).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
  await expect(menu.getByRole("presentation")).toHaveCount(0);
  await expect(menu.getByRole("separator")).toHaveCount(2);
  await expect(menu.locator("[data-menu-icon] svg")).toHaveCount(5);
  await expect(menu.getByRole("menuitem")).toHaveText([
    /^이 가격에 수평선\s*Alt\+H$/,
    /^관심종목에 넣기/,
    /^이 날로 과거 보기 · \d{4}-\d{2}-\d{2}/,
    /^차트 이미지 복사\s*Alt\+Shift\+S$/,
    /^차트 이미지 내려받기\s*Alt\+S$/,
  ]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("가격축 방식 팝오버는 '가격축' 머리 아래 일반·로그·% 세 줄이고 고른 줄이 강조된다", async ({ page, scenario }) => {
  await openSeeded(page, scenario);
  await cell(page).getByRole("combobox", { name: "가격축 방식" }).click();
  const menu = page.getByRole("menu", { name: "가격축 방식", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveClass(/ui-menu-framed/);
  await expect(menu.locator(".pop-frame-title")).toHaveText("가격축");
  const items = menu.getByRole("menuitemradio");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText(/^일반.*가격 그대로/);
  await expect(items.nth(1)).toContainText(/^로그.*L$/);
  await expect(items.nth(2)).toContainText(/^%.*왼쪽 끝 봉 기준/);
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveCount(1);
});

async function resizeCanvasWindow(page: Page, targetWidth: number): Promise<void> {
  const frame = canvasWindow(page, "cell-0");
  const delta = targetWidth - (await boxOf(frame)).width;
  if (Math.abs(delta) >= 0.5) {
    const handle = await boxOf(frame.locator('[data-resize-handle="e"]'));
    const cx = handle.x + handle.width / 2;
    const cy = handle.y + handle.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + (delta < 0 ? -12 : 12), cy, { steps: 2 });
    await page.mouse.move(cx + delta, cy, { steps: 4 });
    await page.mouse.up();
  }
  await expect.poll(async () => Math.round((await boxOf(frame)).width)).toBe(targetWidth);
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
}

test.describe("차트 머리의 봉 주기와 호가 복기 단추", () => {
  test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261126140000" });

  for (const width of WIDTHS) {
    test(`창 폭 ${width}px에서 봉 주기 단추와 호가 복기 단추가 머리 안에 보이고 서로 겹치지 않는다`, async ({ page, scenario }) => {
      await page.addInitScript(installChartProbe);
      seedReplayScenario(scenario);
      const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
      scenario.documents.saveLayout({
        ...layout,
        placement: { v: 1, dock: null, canvas: { rects: { "cell-0": { x: 0.02, y: 0.02, w: 0.5, h: 0.85 } }, order: ["cell-0"] } },
        revision: layout.revision + 1,
      });
      scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
      await page.goto("/chart");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await resizeCanvasWindow(page, width);

      const frame = canvasWindow(page, "cell-0");
      const header = frame.locator("[data-window-header]");
      const headerBox = await boxOf(header);
      const periods = chartPeriods(page);
      await expect(periods).toBeVisible();
      const periodButtons = periods.locator(":scope > button");
      const periodBoxes: Box[] = [];
      for (let index = 0; index < (await periodButtons.count()); index++) periodBoxes.push(await boxOf(periodButtons.nth(index)));
      expect(periodBoxes.length).toBeGreaterThan(0);

      const folded = width < 360;
      if (folded) {
        const more = frame.getByTestId("chart-head-more");
        await expect(more).toBeVisible();
        await more.click();
        await expect(page.getByTestId("chart-head-tools")).toBeVisible();
      }
      const replay = frame.getByTestId("chart-replay-toggle").or(page.getByTestId("chart-head-tools").getByTestId("chart-replay-toggle"));
      await expect(replay).toBeVisible();
      const replayBox = await boxOf(replay);
      expect(replayBox.width).toBeGreaterThan(0);

      const viewport = page.viewportSize()!;
      for (const box of [...periodBoxes, replayBox]) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      }
      if (!folded) {
        for (const box of [...periodBoxes, replayBox]) {
          expect(box.x).toBeGreaterThanOrEqual(headerBox.x - 1);
          expect(box.x + box.width).toBeLessThanOrEqual(headerBox.x + headerBox.width + 1);
          expect(box.y).toBeGreaterThanOrEqual(headerBox.y - 1);
          expect(box.y + box.height).toBeLessThanOrEqual(headerBox.y + headerBox.height + 1);
        }
      }
      for (const box of periodBoxes) expect(overlaps(box, replayBox), "봉 주기 단추와 호가 복기 단추가 겹침").toBe(false);
      for (const [index, box] of periodBoxes.entries()) {
        const next = periodBoxes[index + 1];
        if (next) expect(overlaps(box, next), "봉 주기 단추끼리 겹침").toBe(false);
      }
    });
  }
});


async function openSeededReplayChart(page: Page, scenario: Scenario, width: number) {
  await page.addInitScript(installChartProbe);
  seedReplayScenario(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    placement: { v: 1, dock: null, canvas: { rects: { "cell-0": { x: 0.02, y: 0.02, w: 0.5, h: 0.85 } }, order: ["cell-0"] } },
    revision: layout.revision + 1,
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await resizeCanvasWindow(page, width);
}

const styleOf = (locator: Locator) => locator.evaluate((node) => {
  const style = getComputedStyle(node);
  return { background: style.backgroundColor, weight: style.fontWeight, shadow: style.boxShadow };
});

async function expectFrameHead(popover: Locator, title: string) {
  await expect(popover.locator(":scope > .pop-frame > .pop-frame-head > .pop-frame-title")).toHaveText(title);
}

test.describe("차트 창 popover는 공용 틀의 머리와 줄 모양을 따른다", () => {
  test.use({ viewport: { width: 1440, height: 900 }, clockStart: "20261126140000" });

  test("분봉 목록은 '분봉' 머리 아래 28px 줄 아홉 개이고 글자가 제목과 같은 x에서 시작하며 고른 줄만 옅은 강조면과 600 굵기다", async ({ page, scenario }) => {
    await openSeededReplayChart(page, scenario, 720);
    await chartPeriods(page).getByRole("button", { name: "분봉", exact: true }).click();
    const menu = page.getByRole("menu", { name: "분봉", exact: true });
    await expect(menu).toBeVisible();
    await expectFrameHead(menu, "분봉");
    await expect(menu.locator(".minute-menu-extra, .ui-menu-heading, svg")).toHaveCount(0);

    const items = menu.getByRole("menuitemradio");
    await expect(items).toHaveCount(9);
    const boxes = await Promise.all((await items.all()).map(boxOf));
    for (const box of boxes) expect(box.height).toBe(28);
    const titleBox = await boxOf(menu.locator(".pop-frame-title"));
    const labelBox = await boxOf(items.first().locator(".pop-item-label"));
    expect(Math.abs(labelBox.x - titleBox.x)).toBeLessThanOrEqual(1);

    const accentSoft = await tokenColor(page, "--accent-soft");
    const chosen = menu.locator('[aria-checked="true"]');
    await expect(chosen).toHaveCount(1);
    expect(await styleOf(chosen)).toMatchObject({ background: accentSoft, weight: "600" });
    const other = menu.locator('[aria-checked="false"]').first();
    expect(await styleOf(other)).toMatchObject({ background: "rgba(0, 0, 0, 0)", weight: "400" });
  });

  test("봉 주기 목록은 '봉 주기' 머리 아래 분 묶음과 일~년 묶음이 같은 다섯 칸 격자에 놓이고 고른 칸만 옅은 강조면이다", async ({ page, scenario }) => {
    await openSeededReplayChart(page, scenario, 400);
    await chartPeriods(page).getByRole("button", { name: /^봉 주기/ }).click();
    const menu = page.getByRole("menu", { name: "봉 주기", exact: true });
    await expect(menu).toBeVisible();
    await expectFrameHead(menu, "봉 주기");
    const minutes = menu.getByRole("group", { name: "분", exact: true }).getByRole("menuitemradio");
    const calendar = menu.getByRole("group", { name: "일~년", exact: true }).getByRole("menuitemradio");
    await expect(minutes).toHaveCount(9);
    await expect(calendar).toHaveCount(5);
    const minuteBoxes = await Promise.all((await minutes.all()).map(boxOf));
    const calendarBoxes = await Promise.all((await calendar.all()).map(boxOf));
    for (const [index, box] of calendarBoxes.entries()) {
      expect(Math.abs(box.x - minuteBoxes[index]!.x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(box.width - minuteBoxes[index]!.width)).toBeLessThanOrEqual(0.5);
    }
    for (const box of [...minuteBoxes, ...calendarBoxes]) expect(box.height).toBe(28);
    expect(await styleOf(menu.locator('[aria-checked="true"]'))).toMatchObject({ background: await tokenColor(page, "--accent-soft"), weight: "600" });
    const menuBox = await boxOf(menu);
    expect(menuBox.width).toBe(280);
  });

  test("접힌 차트 도구 목록은 '차트 도구' 머리 아래 도구가 한 줄로 놓이고 첫 도구가 제목과 같은 x에서 시작한다", async ({ page, scenario }) => {
    await openSeededReplayChart(page, scenario, 300);
    await canvasWindow(page, "cell-0").getByTestId("chart-head-more").click();
    const list = page.getByTestId("chart-head-tools");
    await expect(list).toBeVisible();
    await expectFrameHead(list, "차트 도구");
    const row = list.locator(".head-tools-row");
    const tools = await Promise.all((await row.locator("> *").all()).map(boxOf));
    expect(tools.length).toBeGreaterThan(1);
    for (const tool of tools) expect(Math.abs(tool.y - tools[0]!.y)).toBeLessThanOrEqual(1);
    const titleBox = await boxOf(list.locator(".pop-frame-title"));
    expect(Math.abs(tools[0]!.x - titleBox.x)).toBeLessThanOrEqual(1);
  });

  test("재생 설정은 280px 틀의 '재생 설정' 머리 아래 plain 선택과 스위치 줄이고 아래 줄에 키 안내가 있다", async ({ page, scenario }) => {
    await openSeededReplayChart(page, scenario, 640);
    await chartReplayToggle(page).click();
    const bar = chartReplayBar(page);
    await bar.getByTestId("tick-replay-speed-trigger").click();
    const pop = page.getByTestId("tick-replay-settings-popover");
    await expect(pop).toBeVisible();
    await expectFrameHead(pop, "재생 설정");
    expect((await boxOf(pop)).width).toBe(280);
    await expect(pop.locator('.ui-seg[data-variant="boxed"]')).toHaveCount(0);
    await expect(pop.locator('.pop-frame-foot')).toContainText("Esc");

    const modeSeg = pop.getByTestId("tick-replay-mode-switch").locator(".ui-seg");
    await expect(modeSeg).toHaveAttribute("data-variant", "plain");
    const track = await modeSeg.evaluate((node) => ({ background: getComputedStyle(node).backgroundColor, padding: getComputedStyle(node).paddingLeft }));
    expect(track).toEqual({ background: await tokenColor(page, "--hover"), padding: "2px" });
    expect((await styleOf(modeSeg.getByRole("radio", { checked: true }))).weight).toBe("600");

    const skip = pop.getByRole("switch", { name: /빈 구간 건너뛰기/ });
    await expect(skip).toHaveAttribute("aria-checked", "false");
    await skip.click();
    await expect(skip).toHaveAttribute("aria-checked", "true");
    const skipBox = await boxOf(skip);
    const labelBox = await boxOf(pop.locator("label", { hasText: "빈 구간 건너뛰기" }));
    const titleBox = await boxOf(pop.locator(".pop-frame-title"));
    expect(Math.abs(labelBox.x - titleBox.x)).toBeLessThanOrEqual(1);
    expect(skipBox.x).toBeGreaterThan(labelBox.x + labelBox.width - 1);
    expect(skipBox.height).toBe(24);

    await pop.getByRole("radio", { name: "틱 기준" }).click();
    const filter = pop.getByTestId("tick-replay-filter").locator(".ui-seg");
    await expect(filter).toHaveAttribute("data-variant", "plain");
    await expect(pop.getByRole("switch")).toHaveCount(0);
  });

  test("지표 더하기는 제목 대신 검색 칸이 머리이고 목록 글자가 검색 칸과 같은 x에서 시작하며 아래 줄에 일괄 적용이 있다", async ({ page, scenario }) => {
    await openSeededReplayChart(page, scenario, 640);
    const dialog = await openAdd(page);
    const frame = dialog.locator(":scope > .pop-frame");
    await expect(frame.locator("> .pop-frame-search").getByRole("combobox", { name: "지표·비교 찾기" })).toBeVisible();
    await expect(dialog.locator(".pop-frame-head, .ia-head, h3")).toHaveCount(0);
    const searchBox = await boxOf(frame.locator(".pop-search"));
    const rowLabel = await boxOf(dialog.getByRole("option", { name: "이동평균", exact: true }).locator(".ia-row-name > span").first());
    const groupLabel = await boxOf(dialog.locator(".ia-group").first());
    expect(Math.abs(rowLabel.x - searchBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(groupLabel.x - searchBox.x)).toBeLessThanOrEqual(1);
    const foot = frame.locator("> .pop-frame-foot");
    await expect(foot.getByRole("button", { name: /^모든 .+에 적용$/ })).toBeVisible();
    expect(await foot.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(await tokenColor(page, "--hover"));
    await dialog.getByRole("button", { name: "종목 비교", exact: true }).click();
    await expect(frame.locator("> .pop-frame-foot")).toHaveCount(0);
  });
});
