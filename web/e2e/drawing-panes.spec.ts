import type { Logical } from "lightweight-charts";
import type { Locator, Page } from "@playwright/test";
import type { DrawingPanel } from "../src/api/generated/DrawingPanel";
import type { Layout } from "../src/api/generated/Layout";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { QuoteTotalsPage } from "../src/api/generated/QuoteTotalsPage";
import { installChartProbe } from "./chart-probe";
import { chartPoint, drawings, expandDock, mirror, open, pickTool } from "./drawing-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { addInput, closeAdd, kindOption, openAdd, openPanelPlace, switchOn } from "./indicator-ui";
import { selectMinute } from "./select-option";

async function chooseMore(page: Page, rail: Locator, name: string) {
  await rail.getByRole("button", { name: "드로잉 도구 더 보기", exact: true }).click();
  await page.getByRole("menu", { name: "드로잉 도구 더 보기", exact: true }).getByRole("menuitemcheckbox", { name, exact: true }).click();
}

const SYMBOL = "005930";
const RSI_HLINE_ID = "01900000-0000-7000-8000-000000000301";
const MACD_RECT_ID = "01900000-0000-7000-8000-000000000302";
const VOLUME_PANEL: DrawingPanel = { indicator: "volume", scale: "volume", indicatorId: "volume" };
const RSI_PANEL: DrawingPanel = { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi" };
const MACD_PANEL: DrawingPanel = { indicator: "macd", scale: "oscillator_zero", indicatorId: "macd" };

const VOLUME = { id: "volume", spec: { kind: "volume", maPeriod: 20 }, panel: "p-volume", visible: true, style: { colors: ["ind-1"], width: 1 } };
const RSI = { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-2"], width: 1 } };
const MACD = { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p-macd", visible: true, style: { colors: ["ind-3"], width: 1 } };

const paneCount = (page: Page) => page.evaluate(() => window.chartProbe.chart.panes().length);

async function paneMetrics(page: Page, paneIndex: number, value: number, priceScaleId?: string) {
  return page.evaluate(({ paneIndex, value, priceScaleId }) => {
    const chartEl = window.chartProbe.chart.chartElement();
    const hostEl = chartEl.parentElement ?? chartEl;
    const hostRect = hostEl.getBoundingClientRect();
    const pane = window.chartProbe.chart.panes()[paneIndex];
    const paneTop = (pane?.getHTMLElement()?.getBoundingClientRect().top ?? hostRect.top) - hostRect.top;
    const height = pane?.getHeight() ?? 0;
    const series = priceScaleId
      ? pane?.getSeries().find((candidate) => candidate.options().priceScaleId === priceScaleId)
      : pane?.getSeries()[0];
    const localY = series?.priceToCoordinate(value) ?? null;
    return {
      hostLeft: hostRect.left,
      hostTop: hostRect.top,
      plotWidth: window.chartProbe.chart.timeScale().width(),
      paneTop,
      height,
      localY,
      chartY: localY === null ? null : localY + paneTop,
    };
  }, { paneIndex, value, priceScaleId });
}

function configureSubpanes(scenario: Scenario) {
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    indicators: [VOLUME, RSI, MACD],
    panels: [
      { id: "p-volume", stretch: 0.25 },
      { id: "p-rsi", stretch: 0.25 },
      { id: "p-macd", stretch: 0.25 },
    ],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { symbol: SYMBOL, venue: "combined", period: "D", chartSettings }),
  });
}

async function openSubpaneChart(page: Page, scenario: Scenario) {
  configureSubpanes(scenario);
  await page.addInitScript(installChartProbe);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => paneCount(page)).toBe(4);
}

async function openSubpaneDrawings(page: Page, scenario: Scenario) {
  configureSubpanes(scenario);
  const bars = scenario.market.page({ symbol: SYMBOL, period: "D", venue: "combined" }).bars;
  const tRsi = bars.at(-15)!.t;
  const tMacdStart = bars.at(-30)!.t;
  const tMacdEnd = bars.at(-10)!.t;
  scenario.documents.saveDrawing({
    id: RSI_HLINE_ID,
    symbol: SYMBOL,
    tool: "hline",
    points: [{ t: tRsi, price: 70 }],
    style: {},
    text: null,
    locked: false,
    hidden: false,
    periods: null,
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    panel: RSI_PANEL,
    revision: 1,
  });
  scenario.documents.saveDrawing({
    id: MACD_RECT_ID,
    symbol: SYMBOL,
    tool: "rect",
    points: [{ t: tMacdStart, price: 100 }, { t: tMacdEnd, price: -100 }],
    style: {},
    text: null,
    locked: false,
    hidden: false,
    periods: null,
    z: 2,
    group: null,
    scope: { kind: "symbol" },
    panel: MACD_PANEL,
    revision: 1,
  });
  await page.addInitScript(installChartProbe);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => paneCount(page)).toBe(4);
  await expect.poll(async () => {
    const items = await mirror(page);
    const rsi = items.find((item) => item.id === RSI_HLINE_ID);
    const macd = items.find((item) => item.id === MACD_RECT_ID);
    return Boolean(rsi?.points[0] && macd?.points[0] && macd.points[1]);
  }).toBe(true);
}

async function paneHasVLinePixels(page: Page, paneIndex: number, cssX: number): Promise<boolean> {
  return page.evaluate(({ paneIndex, cssX }) => {
    const pane = window.chartProbe.chart.panes()[paneIndex];
    const row = pane?.getHTMLElement();
    if (!pane || !row) return false;
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--draw").trim();
    const hex = raw.startsWith("#") ? raw.slice(1) : "";
    if (hex.length !== 6) return false;
    const target = [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
    const plotWidth = window.chartProbe.chart.timeScale().width();
    const canvases = [...row.querySelectorAll("canvas")].filter((canvas) => {
      const rect = canvas.getBoundingClientRect();
      return Math.abs(rect.width - plotWidth) <= 4 && rect.height >= 20;
    });
    for (const canvas of canvases) {
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const scaleX = canvas.width / rect.width;
      const centerX = Math.round(cssX * scaleX);
      const startX = Math.max(0, centerX - 2);
      const width = Math.min(canvas.width - startX, 5);
      if (width <= 0) continue;
      const startY = Math.floor(canvas.height * 0.1);
      const height = Math.max(1, Math.floor(canvas.height * 0.8));
      const data = ctx.getImageData(startX, startY, width, height).data;
      let matchingRows = 0;
      for (let y = 0; y < height; y++) {
        let rowMatched = false;
        for (let x = 0; x < width; x++) {
          const offset = (y * width + x) * 4;
          const r = data[offset]!;
          const g = data[offset + 1]!;
          const b = data[offset + 2]!;
          const a = data[offset + 3]!;
          if (a >= 120 && Math.abs(r - target[0]!) <= 35 && Math.abs(g - target[1]!) <= 35 && Math.abs(b - target[2]!) <= 35) {
            rowMatched = true;
            break;
          }
        }
        if (rowMatched) matchingRows++;
      }
      if (matchingRows >= Math.max(8, Math.floor(height * 0.5))) return true;
    }
    return false;
  }, { paneIndex, cssX });
}

test("수직선은 RSI를 더하고 지운 뒤에도 아래 패널에 남는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  await open(page);
  await expect.poll(() => paneCount(page)).toBe(2);

  await cell(page).focus();
  await page.keyboard.press("Shift+V");
  const at = await chartPoint(page, 0.55, 0.25);
  await page.mouse.click(at.x, at.y);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);

  await expect.poll(async () => (await mirror(page))[0]?.points[0]?.x ?? null).not.toBeNull();
  const vlineX = (await mirror(page))[0]!.points[0]!.x;
  await expect.poll(() => paneHasVLinePixels(page, 1, vlineX)).toBe(true);

  await switchOn(page, "RSI");
  await closeAdd(page);
  await expect.poll(() => paneCount(page)).toBe(3);

  await expect.poll(() => paneHasVLinePixels(page, 1, vlineX)).toBe(true);
  await expect.poll(() => paneHasVLinePixels(page, 2, vlineX)).toBe(true);

  await openAdd(page);
  await addInput(page).fill("RSI");
  await kindOption(page, "RSI").click();
  await expect(kindOption(page, "RSI")).toHaveAttribute("aria-selected", "false");
  await closeAdd(page);
  await expect.poll(() => paneCount(page)).toBe(2);

  await expect.poll(() => paneHasVLinePixels(page, 1, vlineX)).toBe(true);
});

test("보조지표 패널 드로잉은 각 지표 축과 패널 좌표로 투영된다", async ({ page, scenario }) => {
  await openSubpaneDrawings(page, scenario);

  const items = await mirror(page);
  const rsi = items.find((item) => item.id === RSI_HLINE_ID);
  const macd = items.find((item) => item.id === MACD_RECT_ID);
  expect(rsi?.pane).toBe(2);
  expect(rsi?.panel).toBe("rsi");
  expect(macd?.pane).toBe(3);
  expect(macd?.panel).toBe("macd");

  await expect.poll(async () => {
    const [current, metrics] = await Promise.all([mirror(page), paneMetrics(page, 2, 70)]);
    const y = current.find((item) => item.id === RSI_HLINE_ID)?.points[0]?.y ?? null;
    if (y === null || metrics.chartY === null) return Infinity;
    return Math.abs(y - metrics.chartY);
  }).toBeLessThanOrEqual(1);
});

test("RSI 수평선을 가격 패널 쪽으로 끌어올려도 RSI 패널 안에 고정되고 panel 정보를 보존한다", async ({ page, scenario }) => {
  await openSubpaneDrawings(page, scenario);

  await expect.poll(async () => {
    const [current, metrics] = await Promise.all([mirror(page), paneMetrics(page, 2, 70)]);
    const y = current.find((item) => item.id === RSI_HLINE_ID)?.points[0]?.y ?? null;
    if (y === null || metrics.chartY === null) return Infinity;
    return Math.abs(y - metrics.chartY);
  }).toBeLessThanOrEqual(1);

  const before = await paneMetrics(page, 2, 70);
  const startY = (await mirror(page)).find((item) => item.id === RSI_HLINE_ID)!.points[0]!.y;
  const x = before.hostLeft + before.plotWidth * 0.5;
  await page.mouse.move(x, before.hostTop + startY);
  await page.mouse.down();
  await page.mouse.move(x, before.hostTop + 40, { steps: 10 });
  await page.mouse.up();

  await pollSaved(() => scenario.documents.drawings(SYMBOL).find((d) => d.id === RSI_HLINE_ID)?.points[0]?.price).not.toBe(70);
  const saved = scenario.documents.drawings(SYMBOL).find((d) => d.id === RSI_HLINE_ID);
  expect(saved?.panel).toEqual(RSI_PANEL);

  const [afterItems, afterMetrics] = await Promise.all([mirror(page), paneMetrics(page, 2, 70)]);
  const afterY = afterItems.find((item) => item.id === RSI_HLINE_ID)?.points[0]?.y;
  expect(afterY).toBeDefined();
  expect(afterY!).toBeGreaterThanOrEqual(afterMetrics.paneTop - 1);
  expect(afterY!).toBeLessThanOrEqual(afterMetrics.paneTop + afterMetrics.height + 1);
});

test("RSI 패널 높이를 조절하면 RSI 수평선의 화면 y 좌표가 새 축을 따라간다", async ({ page, scenario }) => {
  await openSubpaneDrawings(page, scenario);

  await expect.poll(async () => {
    const [current, metrics] = await Promise.all([mirror(page), paneMetrics(page, 2, 70)]);
    const y = current.find((item) => item.id === RSI_HLINE_ID)?.points[0]?.y ?? null;
    if (y === null || metrics.chartY === null) return Infinity;
    return Math.abs(y - metrics.chartY);
  }).toBeLessThanOrEqual(1);

  const before = await paneMetrics(page, 2, 70);
  const handle = cell(page).locator('[data-panel-resize="p-rsi"]');
  const box = await handle.boundingBox();
  if (!box) throw new Error("RSI 패널 높이 손잡이가 없습니다");
  const dragX = box.x + box.width * 0.65;
  const dragY = box.y + box.height / 2;
  await page.mouse.move(dragX, dragY);
  await page.mouse.down();
  await page.mouse.move(dragX, dragY - 50, { steps: 8 });
  await page.mouse.up();

  await expect.poll(() => paneMetrics(page, 2, 70).then((metrics) => Math.abs(metrics.height - before.height))).toBeGreaterThan(20);
  await expect.poll(async () => {
    const [current, metrics] = await Promise.all([mirror(page), paneMetrics(page, 2, 70)]);
    const y = current.find((item) => item.id === RSI_HLINE_ID)?.points[0]?.y ?? null;
    if (y === null || metrics.chartY === null) return Infinity;
    return Math.abs(y - metrics.chartY);
  }).toBeLessThanOrEqual(1);
});

async function rsiMagnetSample(page: Page) {
  return page.evaluate(() => {
    const chart = window.chartProbe.chart;
    const chartEl = chart.chartElement();
    const hostEl = chartEl.parentElement ?? chartEl;
    const hostRect = hostEl.getBoundingClientRect();
    const pane = chart.panes()[2];
    const series = pane?.getSeries()[0];
    if (!pane || !series) return null;
    const paneTop = (pane.getHTMLElement()?.getBoundingClientRect().top ?? hostRect.top) - hostRect.top;
    const height = pane.getHeight();
    const ts = chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range || height <= 0) return null;
    const logical = Math.round((range.from + range.to) / 2);
    const x = ts.logicalToCoordinate(logical as Logical);
    const datum = series.dataByIndex(logical);
    if (x === null || !datum || !("value" in datum) || typeof datum.value !== "number" || !Number.isFinite(datum.value)) {
      return null;
    }
    const valueY = series.priceToCoordinate(datum.value);
    if (valueY === null) return null;
    const clickLocalY = valueY > height * 0.5 ? height * 0.15 : height * 0.85;
    return {
      clientX: hostRect.left + x,
      clientY: hostRect.top + paneTop + clickLocalY,
      expectedRsi: datum.value,
    };
  });
}

test("지표 패널에 추세선·수평선·사각형을 그리면 각 기준 지표의 panel 정보로 저장된다", async ({ page, scenario }) => {
  await openSubpaneChart(page, scenario);

  await expect.poll(async () => {
    const [vol, rsi, macd] = await Promise.all([paneMetrics(page, 1, 0), paneMetrics(page, 2, 50), paneMetrics(page, 3, 0)]);
    return vol.height > 20 && rsi.height > 20 && macd.height > 20;
  }).toBe(true);

  const [volBox, rsiBox, macdBox] = await Promise.all([paneMetrics(page, 1, 0), paneMetrics(page, 2, 50), paneMetrics(page, 3, 0)]);

  await cell(page).focus();
  await page.keyboard.press("T");
  await page.mouse.move(rsiBox.hostLeft + rsiBox.plotWidth * 0.35, rsiBox.hostTop + rsiBox.paneTop + rsiBox.height * 0.65);
  await page.mouse.down();
  await page.mouse.move(rsiBox.hostLeft + rsiBox.plotWidth * 0.65, rsiBox.hostTop + rsiBox.paneTop + rsiBox.height * 0.35, { steps: 8 });
  await page.mouse.up();
  await pollSaved(() => scenario.documents.drawings(SYMBOL).find((d) => d.tool === "trendline")?.panel).toEqual(RSI_PANEL);

  await cell(page).focus();
  await page.keyboard.press("H");
  await page.mouse.click(macdBox.hostLeft + macdBox.plotWidth * 0.5, macdBox.hostTop + macdBox.paneTop + macdBox.height * 0.5);
  await pollSaved(() => scenario.documents.drawings(SYMBOL).find((d) => d.tool === "hline")?.panel).toEqual(MACD_PANEL);

  await pickTool(page, "도형", "사각형");
  await page.mouse.move(volBox.hostLeft + volBox.plotWidth * 0.35, volBox.hostTop + volBox.paneTop + volBox.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(volBox.hostLeft + volBox.plotWidth * 0.65, volBox.hostTop + volBox.paneTop + volBox.height * 0.7, { steps: 8 });
  await page.mouse.up();
  await pollSaved(() => scenario.documents.drawings(SYMBOL).find((d) => d.tool === "rect")?.panel).toEqual(VOLUME_PANEL);

  expect(scenario.documents.drawings(SYMBOL)).toHaveLength(3);
});

test("가격 전용 도구 long은 RSI 패널에서 커서가 막히고 눌러도 저장되지 않으며 알림을 보인다", async ({ page, scenario }) => {
  await openSubpaneChart(page, scenario);
  await expect.poll(() => paneMetrics(page, 2, 50).then((metrics) => metrics.height)).toBeGreaterThan(20);

  await pickTool(page, "측정", "매수 포지션");

  const putUrls: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname.startsWith("/api/drawings/")) {
      putUrls.push(request.url());
    }
  });

  const rsiBox = await paneMetrics(page, 2, 50);
  const atX = rsiBox.hostLeft + rsiBox.plotWidth * 0.5;
  const atY = rsiBox.hostTop + rsiBox.paneTop + rsiBox.height * 0.5;
  const hostCursor = () => chartOf(cell(page)).locator(".drawing-mirror").evaluate((el) => (el.parentElement instanceof HTMLElement ? el.parentElement.style.cursor : ""));

  await page.mouse.move(atX, atY);
  await expect.poll(hostCursor).toBe("not-allowed");

  await page.mouse.click(atX, atY);
  await expect(page.getByRole("status").filter({ hasText: "이 도구는 가격 패널에만 그립니다" })).toBeVisible();
  expect(putUrls).toEqual([]);
  expect(scenario.documents.drawings(SYMBOL)).toEqual([]);
});

test("자석 강으로 RSI 패널에 수평선을 놓으면 그 봉의 RSI 값에 붙는다", async ({ page, scenario }) => {
  const uiState = scenario.documents.uiState();
  scenario.documents.saveUiState({
    ...uiState,
    drawing: { ...scenario.documents.uiPrefs().drawing, magnet: true, magnetStrength: "strong" },
    revision: uiState.revision + 1,
  });
  await openSubpaneChart(page, scenario);

  await expect.poll(() => rsiMagnetSample(page)).not.toBeNull();
  const targetSample = await rsiMagnetSample(page);
  if (!targetSample) throw new Error("RSI 샘플을 찾지 못했습니다");

  await cell(page).focus();
  await page.keyboard.press("H");
  await page.mouse.click(targetSample.clientX, targetSample.clientY);

  await pollSaved(() => scenario.documents.drawings(SYMBOL).length).toBe(1);
  const saved = scenario.documents.drawings(SYMBOL)[0]!;
  expect(saved.tool).toBe("hline");
  expect(saved.panel).toEqual(RSI_PANEL);
  expect(saved.points[0]!.price).toBeCloseTo(targetSample.expectedRsi, 5);
});

const indicatorRow = (page: Page, id: string, n = 1) => cell(page, n).locator(`[data-indicator-row="${id}"]`);

async function openObjectTree(page: Page, n = 1) {
  await cell(page, n).click({ position: { x: 12, y: 12 } });
  const rail = await expandDock(page);
  await chooseMore(page, rail, "개체 트리");
  const tree = cell(page, n).getByRole("complementary", { name: "드로잉 개체 트리", exact: true });
  await expect(tree).toBeVisible();
  return tree;
}

test("RSI 숨기기와 패널 접기는 드로잉을 화면에서 빼고 개체 트리에 상태를 표시한다", async ({ page, scenario }) => {
  await openSubpaneDrawings(page, scenario);
  const tree = await openObjectTree(page);
  await expect(tree).toContainText("RSI 14");
  await expect(tree).toContainText("MACD 12 26 9");

  await indicatorRow(page, "rsi").hover();
  await indicatorRow(page, "rsi").getByRole("button", { name: /숨기기/ }).click();
  await expect.poll(async () => (await mirror(page)).some((item) => item.id === RSI_HLINE_ID)).toBe(false);
  await expect.poll(async () => (await mirror(page)).some((item) => item.id === MACD_RECT_ID)).toBe(true);
  await expect(tree).toContainText("지표 숨김");
  await expect(tree.locator('.draw-tree-row[data-hidden="true"]')).toHaveCount(1);

  await indicatorRow(page, "rsi").hover();
  await indicatorRow(page, "rsi").getByRole("button", { name: /보이기/ }).click();
  await expect.poll(async () => (await mirror(page)).some((item) => item.id === RSI_HLINE_ID)).toBe(true);
  await expect(tree).not.toContainText("지표 숨김");

  const bubble = await openPanelPlace(page, "rsi");
  await bubble.getByRole("button", { name: "접기", exact: true }).click();
  await expect(bubble).toHaveCount(0);
  await expect.poll(async () => (await mirror(page)).some((item) => item.id === RSI_HLINE_ID)).toBe(false);
  await expect(tree).toContainText("패널 접힘");
});

test("RSI 지우기는 드로잉을 삭제하지 않고 없는 패널 그룹으로 옮기며 되돌리기로 복원한다", async ({ page, scenario }) => {
  await openSubpaneDrawings(page, scenario);
  const tree = await openObjectTree(page);

  const deleteUrls: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "DELETE" && new URL(request.url()).pathname.startsWith("/api/drawings/")) {
      deleteUrls.push(request.url());
    }
  });

  await indicatorRow(page, "rsi").hover();
  await indicatorRow(page, "rsi").getByRole("button", { name: /패널 닫기/ }).click();
  await expect.poll(() => paneCount(page)).toBe(3);
  await expect.poll(async () => (await mirror(page)).some((item) => item.id === RSI_HLINE_ID)).toBe(false);
  expect(deleteUrls).toEqual([]);
  expect(scenario.documents.drawings(SYMBOL).some((d) => d.id === RSI_HLINE_ID)).toBe(true);

  const missingGroup = tree.locator(".draw-tree-group[data-missing]");
  await expect(missingGroup).toContainText("이 칸에 없는 패널");
  await expect(missingGroup).toContainText("70.00");

  await page.getByRole("status").getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect.poll(() => paneCount(page)).toBe(4);
  await expect.poll(async () => (await mirror(page)).some((item) => item.id === RSI_HLINE_ID)).toBe(true);
  await expect(missingGroup).toHaveCount(0);
  await expect(tree).toContainText("RSI 14");
});

test("RSI를 MACD 패널에 합치면 같은 pane에서 각 축으로 투영되고 기준 지표 전환과 분리가 동작한다", async ({ page, scenario }) => {
  await openSubpaneDrawings(page, scenario);

  const macdBox = await paneMetrics(page, 3, 0);
  const grip = indicatorRow(page, "rsi").locator("[data-indicator-grip]");
  const gripBox = await grip.boundingBox();
  if (!gripBox) throw new Error("RSI 그립 손잡이가 없습니다");
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(macdBox.hostLeft + macdBox.plotWidth * 0.45, macdBox.hostTop + macdBox.paneTop + macdBox.height * 0.5, { steps: 10 });
  await page.mouse.up();

  await expect.poll(() => paneCount(page)).toBe(3);
  await expect.poll(async () => {
    const items = await mirror(page);
    const rsi = items.find((item) => item.id === RSI_HLINE_ID);
    const macd = items.find((item) => item.id === MACD_RECT_ID);
    return rsi?.pane === 2 && macd?.pane === 2;
  }).toBe(true);

  await expect.poll(async () => {
    const [items, metrics] = await Promise.all([mirror(page), paneMetrics(page, 2, 70, "left")]);
    const y = items.find((item) => item.id === RSI_HLINE_ID)?.points[0]?.y ?? null;
    if (y === null || metrics.chartY === null) return Infinity;
    return Math.abs(y - metrics.chartY);
  }).toBeLessThanOrEqual(1);

  const tree = await openObjectTree(page);
  await expect(tree.locator(".draw-tree-group-head").filter({ hasText: "MACD 12 26 9 + RSI 14" })).toBeVisible();
  await expect(tree.locator(".draw-tree-subgroup-head")).toHaveText(["MACD 12 26 9", "RSI 14"]);

  const beforeSwitchY = (await mirror(page)).find((item) => item.id === RSI_HLINE_ID)!.points[0]!.y;
  await tree.getByRole("listitem").filter({ hasText: "수평선" }).locator(".draw-tree-name").click();
  await cell(page).getByRole("button", { name: "드로잉 세부 설정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "수평선 세부 설정", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "좌표", exact: true }).click();
  await expect(dialog.getByLabel("값", { exact: true })).toBeVisible();
  const refSelect = dialog.getByLabel("기준 지표", { exact: true });
  await expect(refSelect).toHaveValue("rsi");

  await refSelect.selectOption("macd");
  await pollSaved(() => scenario.documents.drawings(SYMBOL).find((d) => d.id === RSI_HLINE_ID)?.panel).toEqual(MACD_PANEL);
  await expect.poll(async () => {
    const y = (await mirror(page)).find((item) => item.id === RSI_HLINE_ID)?.points[0]?.y ?? null;
    return y === null ? Infinity : Math.abs(y - beforeSwitchY);
  }).toBeLessThanOrEqual(2);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await pollSaved(() => scenario.documents.drawings(SYMBOL).find((d) => d.id === RSI_HLINE_ID)?.panel).toEqual(RSI_PANEL);

  await tree.getByRole("button", { name: "개체 트리 닫기", exact: true }).click();
  const mergedBox = await paneMetrics(page, 2, 0);
  const rsiGrip = indicatorRow(page, "rsi").locator("[data-indicator-grip]");
  const rsiGripBox = await rsiGrip.boundingBox();
  if (!rsiGripBox) throw new Error("분리할 RSI 그립 손잡이가 없습니다");
  await page.mouse.move(rsiGripBox.x + rsiGripBox.width / 2, rsiGripBox.y + rsiGripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(mergedBox.hostLeft + mergedBox.plotWidth * 0.45, mergedBox.hostTop + mergedBox.paneTop + mergedBox.height - 6, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => paneCount(page)).toBe(4);
  await expect.poll(async () => {
    const items = await mirror(page);
    const rsi = items.find((item) => item.id === RSI_HLINE_ID);
    const macd = items.find((item) => item.id === MACD_RECT_ID);
    return Boolean(rsi && macd && rsi.pane !== macd.pane);
  }).toBe(true);
});

test("RSI가 없는 다른 칸에서는 RSI 드로잉이 없는 패널 그룹에만 있고 붙여넣기 시 안내 알림을 보인다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const withRsi = {
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    indicators: [VOLUME, RSI],
    panels: [{ id: "p-volume", stretch: 0.25 }, { id: "p-rsi", stretch: 0.25 }],
  };
  const withoutRsi = {
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    indicators: [VOLUME],
    panels: [{ id: "p-volume", stretch: 0.25 }],
  };
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: SYMBOL, venue: "combined", period: "D", chartSettings: withRsi },
    { id: "cell-1", link: "b", kind: "chart", symbol: SYMBOL, venue: "combined", period: "D", chartSettings: withoutRsi },
  ];
  const root = {
    kind: "split",
    dir: "row",
    ratio: 0.5,
    first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
    second: { kind: "group", id: "g2", tabs: ["cell-1"], active: "cell-1" },
  };
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
  const bars = scenario.market.page({ symbol: SYMBOL, period: "D", venue: "combined" }).bars;
  scenario.documents.saveDrawing({
    id: RSI_HLINE_ID,
    symbol: SYMBOL,
    tool: "hline",
    points: [{ t: bars.at(-15)!.t, price: 70 }],
    style: {},
    text: null,
    locked: false,
    hidden: false,
    periods: null,
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    panel: RSI_PANEL,
    revision: 1,
  });

  await page.goto("/");
  for (const n of [1, 2]) {
    await expect(cell(page, n)).toHaveAttribute("aria-busy", "false");
  }
  await expect.poll(async () => (await mirror(page, 1)).some((item) => item.id === RSI_HLINE_ID)).toBe(true);
  await expect.poll(async () => (await mirror(page, 2)).length).toBe(0);

  const tree2 = await openObjectTree(page, 2);
  await expect(tree2.locator(".draw-tree-group[data-missing]")).toContainText("이 칸에 없는 패널");
  await expect(tree2.locator(".draw-tree-group[data-missing]").getByRole("listitem")).toHaveCount(1);

  const tree1 = await openObjectTree(page, 1);
  await tree1.getByRole("listitem").first().locator(".draw-tree-name").click();
  await cell(page, 1).focus();
  await page.keyboard.press("Control+c");

  await cell(page, 2).click({ position: { x: 12, y: 12 } });
  await cell(page, 2).focus();
  await page.keyboard.press("Control+v");
  await expect(page.getByRole("status").filter({ hasText: "붙여넣은 드로잉 1개는 이 칸에 맞는 지표가 없어 보이지 않습니다" })).toBeVisible();
});

test("총잔량 드로잉은 분봉에서 보이고 일봉으로 바꾸면 빠졌다가 분봉으로 돌아오면 다시 보인다", async ({ page, scenario }) => {
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const qtPanel: DrawingPanel = { indicator: "quoteTotals", scale: "quote_density", indicatorId: "qt" };
  const qtDrawingId = "01900000-0000-7000-8000-000000000309";
  const minuteBars = scenario.market.page({ symbol: SYMBOL, period: "5m", venue: "combined" }).bars;
  const chartSettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    compare: [],
    indicators: [{ id: "qt", spec: { kind: "quoteTotals", unit: "density" }, panel: "quotes", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    panels: [{ id: "quotes", stretch: 0.28 }],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { symbol: SYMBOL, venue: "combined", period: "5m", chartSettings }),
  });
  scenario.documents.saveDrawing({
    id: qtDrawingId,
    symbol: SYMBOL,
    tool: "hline",
    points: [{ t: minuteBars.at(-10)!.t, price: 2.5 }],
    style: {},
    text: null,
    locked: false,
    hidden: false,
    periods: null,
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    panel: qtPanel,
    revision: 1,
  });
  scenario.on(
    (url, request) => request.method() === "GET" && /^\/api\/symbols\/[^/]+\/quote-totals$/.test(url.pathname),
    (request) => {
      const to = new URL(request.url()).searchParams.get("to") ?? "2026-11-09";
      const body: QuoteTotalsPage = {
        available: true,
        venue: "combined",
        days: [{ date: to, state: "closed" }],
        points: minuteBars.map((b) => ({
          t: b.t,
          ask: 61_287,
          bid: 110_859,
          askWon: 12_300_000_000,
          bidWon: 22_100_000_000,
          askBandWon: 4_000_000_000,
          bidBandWon: 6_000_000_000,
          askSpanPpm: 5_000,
          bidSpanPpm: 5_000,
        })),
      };
      return { body };
    },
  );

  await page.addInitScript(installChartProbe);
  await page.goto("/?symbol=005930&period=5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => {
    const item = (await mirror(page)).find((d) => d.id === qtDrawingId);
    return item?.panel === "qt" && item.pane === 1;
  }).toBe(true);

  const periods = page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("group", { name: "봉 주기" });
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => (await mirror(page)).some((d) => d.id === qtDrawingId)).toBe(false);

  await selectMinute(periods.getByRole("button", { name: "분봉", exact: true }), "5m");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(async () => {
    const item = (await mirror(page)).find((d) => d.id === qtDrawingId);
    return item?.panel === "qt" && item.pane === 1;
  }).toBe(true);
});
