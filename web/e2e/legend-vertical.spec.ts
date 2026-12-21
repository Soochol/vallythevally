import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type ChartSettings, type IndicatorConfig, parseChartSettings, SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import type { IndicatorColor } from "../src/chart/indicators/kinds";
import { normalizeHex } from "../src/lib/colors";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, type Scenario, test, saveLayout } from "./harness";
import { PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const MA = (id: string, period: number, color: IndicatorColor, method: "sma" | "ema" = "sma"): IndicatorConfig => ({
  id,
  spec: { kind: "ma", method, period },
  panel: "price",
  visible: true,
  style: { colors: [color], width: 1 },
});

const BB = (id: string): IndicatorConfig => ({
  id,
  spec: { kind: "bollinger", period: 20, k: 2 },
  panel: "price",
  visible: true,
  style: { colors: ["ind-4", "ind-4", "ind-4"], width: 1 },
});

const ICHI = (id: string): IndicatorConfig => ({
  id,
  spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
  panel: "price",
  visible: true,
  style: { colors: ["ind-1", "ind-2", "ind-3", "ind-4", "ind-5"], width: 1 },
});

const VOLUME_PANEL: IndicatorConfig = {
  id: "vol",
  spec: { kind: "volume", maPeriod: null },
  panel: "p-vol",
  visible: true,
  style: { colors: ["ind-1"], width: 1 },
};

const RSI_PANEL: IndicatorConfig = {
  id: "rsi",
  spec: { kind: "rsi", period: 14, signal: null },
  panel: "p-vol",
  visible: true,
  style: { colors: ["ind-2"], width: 1 },
};

const MACD_COLLAPSED: IndicatorConfig = {
  id: "macd",
  spec: { kind: "macd", fast: 12, slow: 26, signal: 9 },
  panel: "p-macd",
  visible: true,
  style: { colors: ["ind-3"], width: 1 },
};

function chartWindow(id: string, settings: Partial<ChartSettings>): LayoutWindow {
  return {
    id,
    kind: "chart",
    link: null,
    symbol: "005930",
    venue: "combined",
    period: "D",
    chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 40, ...settings },
  };
}

function twoChartPlacement(ids: [string, string]) {
  return {
    v: 1,
    dock: {
      root: {
        kind: "split",
        dir: "row",
        ratio: 0.5,
        first: { kind: "group", id: `g-${ids[0]}`, tabs: [ids[0]], active: ids[0] },
        second: { kind: "group", id: `g-${ids[1]}`, tabs: [ids[1]], active: ids[1] },
      },
      floats: [],
    },
    canvas: null,
  };
}

function seedWindows(scenario: Scenario, windows: LayoutWindow[], placement: object = {}) {
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows, placement, revision: layout.revision + 1 });
}

async function waitReady(page: Page, n = 1) {
  await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page, n))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 6; i++) await new Promise<void>((r) => requestAnimationFrame(() => r()));
  });
}

async function priceRowIds(page: Page, n = 1): Promise<string[]> {
  return cell(page, n)
    .locator(".chart-legend [data-indicator-fold-panel] [data-indicator-row]")
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.indicatorRow ?? ""));
}

const savedIndicators = (scenario: Scenario) =>
  parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).indicators;

async function priceSeriesColorsInOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const pane0 = window.chartProbe.chart.panes()[0];
    if (!pane0) return [];
    return pane0
      .getSeries()
      .filter((s) => s.seriesType() === "Custom")
      .sort((a, b) => a.seriesOrder() - b.seriesOrder())
      .map((s) => String((s.options() as { color?: string }).color ?? ""));
  });
}

test("가격 패널 지표는 세로 한 줄씩 전체 이름으로 쌓이고 접기 버튼은 펼침 시 아래·접힘 시 OHLC 아래에 놓이며 새로고침 후 복원된다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedWindows(scenario, [
    chartWindow("cell-0", {
      indicators: [VOLUME_PANEL, MA("ma5", 5, "ind-1", "sma"), MA("ma20", 20, "ind-2", "ema"), BB("bb"), ICHI("ichi")],
      panels: [{ id: "p-vol", stretch: 0.25 }],
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitReady(page);

  const c = cell(page);
  const rows = c.locator(".chart-legend [data-indicator-fold-panel] [data-indicator-row]");
  const foldBtn = c.locator("[data-indicator-fold]");
  const ohlcLine = c.locator("[data-ohlc-line]");

  await expect(rows).toHaveCount(4);
  await expect(foldBtn).toHaveAttribute("aria-expanded", "true");
  await expect(foldBtn).toContainText("지표 4");
  await expect(foldBtn.locator("[data-fold-caret]")).toHaveAttribute("data-fold-caret", "up");

  const boxes = await rows.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    const edit = el.querySelector<HTMLElement>("[data-indicator-edit]")!;
    return {
      id: (el as HTMLElement).dataset.indicatorRow ?? "",
      x: r.x,
      y: r.y,
      bottom: r.bottom,
      height: r.height,
      text: edit.textContent ?? "",
      truncated: edit.scrollWidth > edit.clientWidth + 1,
    };
  }));
  expect(boxes.map((b) => b.id)).toEqual(["ma5", "ma20", "bb", "ichi"]);
  for (let i = 1; i < boxes.length; i++) {
    expect(Math.abs(boxes[i]!.x - boxes[0]!.x)).toBeLessThanOrEqual(1);
    expect(boxes[i]!.y).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 0.5);
  }
  for (const box of boxes) expect(box.truncated, `${box.id} 이름 잘림`).toBe(false);
  expect(boxes[0]!.text).toContain("이동평균");
  expect(boxes[1]!.text).toContain("이동평균 지수");
  expect(boxes[2]!.text).toContain("볼린저 밴드");
  expect(boxes[3]!.text).toContain("일목균형표");

  const expandedFoldBox = (await foldBtn.boundingBox())!;
  const lastRow = boxes[boxes.length - 1]!;
  expect(expandedFoldBox.y).toBeGreaterThanOrEqual(lastRow.bottom - 1);

  await page.mouse.move(720, 400);
  await expect(chartOf(c)).toHaveAttribute("data-chart-hover", "true");
  const hoveredTruncated = await rows.evaluateAll((els) => els.map((el) => {
    const edit = el.querySelector<HTMLElement>("[data-indicator-edit]")!;
    return { id: (el as HTMLElement).dataset.indicatorRow ?? "", truncated: edit.scrollWidth > edit.clientWidth + 1 };
  }));
  for (const item of hoveredTruncated) expect(item.truncated, `${item.id} 호버 이름 잘림`).toBe(false);

  await foldBtn.click();
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");
  await expect(foldBtn.locator("[data-fold-caret]")).toHaveAttribute("data-fold-caret", "down");
  await expect(rows.first()).toBeHidden();

  const ohlcBox = (await ohlcLine.boundingBox())!;
  const foldedFoldBox = (await foldBtn.boundingBox())!;
  expect(foldedFoldBox.y).toBeGreaterThanOrEqual(ohlcBox.y + ohlcBox.height - 1);
  expect(foldedFoldBox.y).toBeLessThan(lastRow.y);

  await page.reload();
  await waitReady(page);
  await expect(foldBtn).toHaveAttribute("aria-expanded", "false");
  await expect(rows.first()).toBeHidden();
  const reloadedFoldBox = (await foldBtn.boundingBox())!;
  const reloadedOhlcBox = (await ohlcLine.boundingBox())!;
  expect(reloadedFoldBox.y).toBeGreaterThanOrEqual(reloadedOhlcBox.y + reloadedOhlcBox.height - 1);
  expect(reloadedFoldBox.y).toBeLessThan(lastRow.y);
});

test("가격 패널 지표 드래그 순서 변경·삽입선·Esc/영역 밖 취소·Ctrl+Z 되돌리기·그리기 순서·새로고침 저장을 검증한다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedWindows(scenario, [
    chartWindow("cell-0", {
      indicators: [
        MA("ma5", 5, normalizeHex("#FF1111")!, "sma"),
        MA("ma20", 20, normalizeHex("#22CC22")!, "ema"),
        BB("bb"),
      ],
      panels: [],
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitReady(page);

  const c = cell(page);
  await expect.poll(() => priceSeriesColorsInOrder(page).then((colors) => colors.length)).toBe(5);
  const initialColors = await priceSeriesColorsInOrder(page);
  expect(initialColors[0]).toBe("#FF1111");
  expect(initialColors[1]).toBe("#22CC22");

  const ma5Row = c.locator('[data-indicator-row="ma5"]');
  const bbRow = c.locator('[data-indicator-row="bb"]');
  await ma5Row.hover();

  const gripBox = (await ma5Row.locator("[data-indicator-grip]").boundingBox())!;
  const bbBox = (await bbRow.boundingBox())!;

  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bbBox.x + 40, bbBox.y + bbBox.height * 0.85, { steps: 8 });
  await expect(c.locator('[data-pane-dnd-reorder][data-visible="true"]')).toHaveCount(1);
  await expect(c.locator('[data-pane-dnd-merge][data-visible="true"]')).toHaveCount(0);
  await expect(c.locator('[data-pane-dnd-split][data-visible="true"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(c.locator('[data-pane-dnd-reorder][data-visible="true"]')).toHaveCount(0);
  expect(await priceRowIds(page)).toEqual(["ma5", "ma20", "bb"]);

  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(900, 450, { steps: 8 });
  await expect(c.locator('[data-pane-dnd-reorder][data-visible="true"]')).toHaveCount(0);
  await expect(c.locator('[data-pane-dnd-merge][data-visible="true"]')).toHaveCount(0);
  await expect(c.locator('[data-pane-dnd-split][data-visible="true"]')).toHaveCount(0);
  await page.mouse.up();
  expect(await priceRowIds(page)).toEqual(["ma5", "ma20", "bb"]);

  await ma5Row.hover();
  const grip2 = (await ma5Row.locator("[data-indicator-grip]").boundingBox())!;
  await page.mouse.move(grip2.x + grip2.width / 2, grip2.y + grip2.height / 2);
  await page.mouse.down();
  await page.mouse.move(bbBox.x + 40, bbBox.y + bbBox.height - 2, { steps: 8 });
  await expect(c.locator('[data-pane-dnd-reorder][data-visible="true"]')).toHaveCount(1);
  await page.mouse.up();

  await expect.poll(() => priceRowIds(page)).toEqual(["ma20", "bb", "ma5"]);
  await saveLayout(page);
  await pollSaved(() => savedIndicators(scenario).map((i) => i.id)).toEqual(["ma20", "bb", "ma5"]);
  await expect.poll(() => priceSeriesColorsInOrder(page).then((colors) => [colors[0], colors.at(-1)])).toEqual(["#22CC22", "#FF1111"]);

  await c.focus();
  await page.keyboard.press("Control+z");
  await expect.poll(() => priceRowIds(page)).toEqual(["ma5", "ma20", "bb"]);
  await saveLayout(page);
  await pollSaved(() => savedIndicators(scenario).map((i) => i.id)).toEqual(["ma5", "ma20", "bb"]);
  await expect.poll(() => priceSeriesColorsInOrder(page).then((colors) => [colors[0], colors[1]])).toEqual(["#FF1111", "#22CC22"]);

  await ma5Row.hover();
  const grip3 = (await ma5Row.locator("[data-indicator-grip]").boundingBox())!;
  const bbBox2 = (await bbRow.boundingBox())!;
  await page.mouse.move(grip3.x + grip3.width / 2, grip3.y + grip3.height / 2);
  await page.mouse.down();
  await page.mouse.move(bbBox2.x + 40, bbBox2.y + bbBox2.height - 2, { steps: 8 });
  await page.mouse.up();
  await saveLayout(page);
  await pollSaved(() => savedIndicators(scenario).map((i) => i.id)).toEqual(["ma20", "bb", "ma5"]);

  await page.reload();
  await waitReady(page);
  expect(await priceRowIds(page)).toEqual(["ma20", "bb", "ma5"]);
  await expect.poll(() => priceSeriesColorsInOrder(page).then((colors) => [colors[0], colors.at(-1)])).toEqual(["#22CC22", "#FF1111"]);
});

test("가격 패널 지표 이름 버튼에서 Alt+ArrowDown·Alt+ArrowUp으로 순서를 바꾸고 초점을 유지한다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedWindows(scenario, [
    chartWindow("cell-0", {
      indicators: [MA("ma5", 5, "ind-1", "sma"), MA("ma20", 20, "ind-2", "ema"), BB("bb")],
      panels: [],
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitReady(page);

  const ma5Edit = cell(page).locator('[data-indicator-row="ma5"] [data-indicator-edit]');
  await ma5Edit.focus();
  await expect(ma5Edit).toBeFocused();

  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => priceRowIds(page)).toEqual(["ma20", "ma5", "bb"]);
  await expect(ma5Edit).toBeFocused();

  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => priceRowIds(page)).toEqual(["ma20", "bb", "ma5"]);
  await expect(ma5Edit).toBeFocused();

  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => priceRowIds(page)).toEqual(["ma20", "ma5", "bb"]);
  await expect(ma5Edit).toBeFocused();
  await saveLayout(page);
  await pollSaved(() => savedIndicators(scenario).map((i) => i.id)).toEqual(["ma20", "ma5", "bb"]);
});

test("가격 패널에 겹친 거래량은 목록 안에서 순서를 바꾸고 아래 경계로 끌면 새 패널로 분리한다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedWindows(scenario, [
    chartWindow("cell-0", {
      indicators: [
        MA("ma5", 5, "ind-1", "sma"),
        MA("ma20", 20, "ind-2", "ema"),
        { id: "vol", spec: { kind: "volume", maPeriod: null }, panel: "price", visible: true, style: { colors: ["ind-3"], width: 1 } },
      ],
      panels: [],
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitReady(page);

  const c = cell(page);
  const paneCount = () => page.evaluate(() => window.chartProbe.chart.panes().length);
  expect(await paneCount()).toBe(1);

  const volRow = c.locator('[data-indicator-row="vol"]');
  const ma5Row = c.locator('[data-indicator-row="ma5"]');
  await volRow.hover();
  const volGrip = (await volRow.locator("[data-indicator-grip]").boundingBox())!;
  const ma5Box = (await ma5Row.boundingBox())!;

  await page.mouse.move(volGrip.x + volGrip.width / 2, volGrip.y + volGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(ma5Box.x + 30, ma5Box.y + 2, { steps: 8 });
  await expect(c.locator('[data-pane-dnd-reorder][data-visible="true"]')).toHaveCount(1);
  await page.mouse.up();

  await expect.poll(() => priceRowIds(page)).toEqual(["vol", "ma5", "ma20"]);
  expect(await paneCount()).toBe(1);

  await volRow.hover();
  const volGrip2 = (await volRow.locator("[data-indicator-grip]").boundingBox())!;
  const pricePane = await page.evaluate(() => {
    const el = window.chartProbe.chart.panes()[0]!.getHTMLElement()!;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * 0.4, bottom: r.bottom };
  });
  await page.mouse.move(volGrip2.x + volGrip2.width / 2, volGrip2.y + volGrip2.height / 2);
  await page.mouse.down();
  await page.mouse.move(pricePane.x, pricePane.bottom - 10, { steps: 10 });
  await expect(c.locator('[data-pane-dnd-split][data-visible="true"]')).toHaveCount(1);
  await page.mouse.up();

  await expect.poll(paneCount).toBe(2);
  await saveLayout(page);
  await pollSaved(() => savedIndicators(scenario).find((i) => i.id === "vol")?.panel).not.toBe("price");
});

test("데스크톱 두 차트에서 호버한 차트만 지표·비교 값과 조작을 보이고 벗어나면 이름 정렬·단계·여백을 유지하며 드래그 중에는 유지한다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedWindows(
    scenario,
    [
      chartWindow("cell-0", {
        indicators: [
          MA("ma5", 5, "ind-1", "sma"),
          MA("ma20", 20, "ind-2", "ema"),
          MA("bad", 0, "ind-3"),
          VOLUME_PANEL,
          RSI_PANEL,
          MACD_COLLAPSED,
        ],
        panels: [
          { id: "p-vol", stretch: 0.34 },
          { id: "p-macd", stretch: 0.25, collapsed: true },
        ],
        compare: ["000660"],
      }),
      chartWindow("cell-1", {
        indicators: [MA("ma5", 5, "ind-1", "sma"), MA("ma20", 20, "ind-2", "ema"), VOLUME_PANEL],
        panels: [{ id: "p-vol", stretch: 0.25 }],
      }),
    ],
    twoChartPlacement(["cell-0", "cell-1"]),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitReady(page, 1);
  await waitReady(page, 2);

  const c1 = cell(page, 1);
  const c2 = cell(page, 2);
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-values]')).not.toBeEmpty();
  await expect(c1.locator('[data-compare-row="000660"]')).not.toHaveAttribute("data-last-t", "");
  await expect(c1.locator('[data-indicator-row="bad"]')).toContainText("설정 오류");

  await page.mouse.move(2, 2);
  await expect(chartOf(c1)).toHaveAttribute("data-chart-hover", "false");
  await expect(chartOf(c2)).toHaveAttribute("data-chart-hover", "false");

  const snapshotCell1 = () => page.evaluate(() => {
    const probe = window.chartProbes.find(({ chart }) => chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("칸 1 프로브가 없습니다");
    const section = probe.chart.chartElement().closest("section")!;
    const host = probe.chart.chartElement().closest<HTMLElement>("[data-legend-tier]")!;
    const nameLefts = Object.fromEntries(
      [...section.querySelectorAll<HTMLElement>("[data-indicator-row]")].map((row) => [
        row.dataset.indicatorRow ?? "",
        row.querySelector<HTMLElement>("[data-indicator-edit]")!.getBoundingClientRect().left,
      ]),
    );
    const priceMargins = probe.chart.priceScale("right").options().scaleMargins;
    const panelMargins = probe.chart.panes().slice(1).map((pane) => pane.getSeries().map((s) => s.priceScale().options().scaleMargins));
    return { tier: host.dataset.legendTier, nameLefts, priceMargins, panelMargins };
  });

  await expect(c1.locator("[data-legend-head] [role=heading]")).toBeVisible();
  await expect(c1.locator("[data-price-row]")).toBeVisible();
  await expect(c1.locator("[data-ohlc]")).toBeVisible();
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-values]')).toBeHidden();
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-grip]')).toHaveCSS("visibility", "hidden");
  await expect(c1.locator('[data-indicator-row="vol"] [data-indicator-axis]')).toBeHidden();
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-command="toggle"]')).toBeHidden();
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-command="remove"]')).toBeHidden();
  await expect(c1.locator('[data-compare-row="000660"] [data-compare-value]')).toBeHidden();
  await expect(c1.locator('[data-compare-row="000660"] [data-compare-remove]')).toBeHidden();
  await expect(c1.locator('[data-compare-row="000660"]')).toContainText("SK하이닉스");
  await expect(c1.locator('[data-indicator-row="bad"]')).toContainText("설정 오류");
  await expect(c1.locator('[data-indicator-row="bad"] span').filter({ hasText: "설정 오류" })).toBeVisible();
  await expect(c1.locator('[data-indicator-row="macd"] [data-indicator-command="collapse"]')).toBeVisible();

  const unhovered = await snapshotCell1();

  const c1Box = (await chartOf(c1).boundingBox())!;
  await page.mouse.move(c1Box.x + c1Box.width * 0.5, c1Box.y + c1Box.height * 0.4);
  await expect(chartOf(c1)).toHaveAttribute("data-chart-hover", "true");
  await expect(chartOf(c2)).toHaveAttribute("data-chart-hover", "false");

  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-values]')).toBeVisible();
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-grip]')).toHaveCSS("visibility", "visible");
  await expect(c1.locator('[data-indicator-row="vol"] [data-indicator-axis]')).toBeVisible();
  await expect(c1.locator('[data-indicator-row="rsi"] [data-indicator-axis]')).toBeVisible();
  await expect(c1.locator('[data-compare-row="000660"] [data-compare-value]')).toBeVisible();
  await expect(c2.locator('[data-indicator-row="ma5"] [data-indicator-values]')).toBeHidden();
  await expect(c2.locator('[data-indicator-row="vol"] [data-indicator-values]')).toBeHidden();

  const hovered = await snapshotCell1();
  expect(hovered.tier).toBe(unhovered.tier);
  expect(hovered.priceMargins).toEqual(unhovered.priceMargins);
  expect(hovered.panelMargins).toEqual(unhovered.panelMargins);
  for (const [id, leftBefore] of Object.entries(unhovered.nameLefts)) {
    expect(Math.abs((hovered.nameLefts[id] ?? 0) - leftBefore), `${id} 이름 x좌표`).toBeLessThanOrEqual(1);
  }

  const grip = (await c1.locator('[data-indicator-row="ma5"] [data-indicator-grip]').boundingBox())!;
  const c2Box = (await chartOf(c2).boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(c2Box.x + c2Box.width * 0.5, c2Box.y + 200, { steps: 8 });
  await expect(chartOf(c1)).toHaveAttribute("data-chart-dragging", "true");
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-values]')).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(chartOf(c1)).not.toHaveAttribute("data-chart-dragging", "true");
  await expect(c1.locator('[data-indicator-row="ma5"] [data-indicator-values]')).toBeHidden();
});

test.describe("휴대폰 390px", () => {
  test.use(PHONE);

  test("휴대폰 화면에서는 호버 없이 지표 값이 항상 보인다", async ({ page }) => {
    await page.addInitScript(installChartProbe);
    await page.addInitScript((chartSettings) => {
      localStorage.setItem(
        "vally.phone.state",
        JSON.stringify({
          symbol: "005930",
          period: "D",
          lastMinute: "5m",
          priceAlerts: [],
          chartSettings,
        }),
      );
    }, {
      v: 2,
      style: "candle",
      scale: "normal",
      compare: [],
      indicators: [MA("ma5", 5, "ind-1"), MA("ma20", 20, "ind-2"), VOLUME_PANEL],
      panels: [{ id: "p-vol", stretch: 0.25 }],
    });
    await page.goto("/?screen=stock&code=005930");
    await waitReady(page);

    const c = cell(page);
    await expect(chartOf(c)).toHaveAttribute("data-chart-hover", "false");
    await expect(c.locator('[data-indicator-row="vol"] [data-indicator-values]')).toBeVisible();
    await expect(c.locator('[data-indicator-row="vol"] [data-indicator-values]')).not.toBeEmpty();

    await c.locator("[data-indicator-fold]").click();
    await expect(c.locator('[data-indicator-row="ma5"] [data-indicator-values]')).toBeVisible();
    await expect(c.locator('[data-indicator-row="ma5"] [data-indicator-values]')).not.toBeEmpty();
  });
});
