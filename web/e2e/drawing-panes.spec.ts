import type { Page } from "@playwright/test";
import type { DrawingPanel } from "../src/api/generated/DrawingPanel";
import type { Layout } from "../src/api/generated/Layout";
import { installChartProbe } from "./chart-probe";
import { chartPoint, drawings, mirror, open } from "./drawing-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, withFirstChart, type Scenario } from "./harness";
import { addInput, closeAdd, kindOption, openAdd, switchOn } from "./indicator-ui";

const SYMBOL = "005930";
const RSI_HLINE_ID = "01900000-0000-7000-8000-000000000301";
const MACD_RECT_ID = "01900000-0000-7000-8000-000000000302";
const RSI_PANEL: DrawingPanel = { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi" };
const MACD_PANEL: DrawingPanel = { indicator: "macd", scale: "oscillator_zero", indicatorId: "macd" };

const VOLUME = { id: "volume", spec: { kind: "volume", maPeriod: 20 }, panel: "p-volume", visible: true, style: { colors: ["ind-1"], width: 1 } };
const RSI = { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-2"], width: 1 } };
const MACD = { id: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 }, panel: "p-macd", visible: true, style: { colors: ["ind-3"], width: 1 } };

const paneCount = (page: Page) => page.evaluate(() => window.chartProbe.chart.panes().length);

async function paneMetrics(page: Page, paneIndex: number, value: number) {
  return page.evaluate(({ paneIndex, value }) => {
    const chartEl = window.chartProbe.chart.chartElement();
    const hostEl = chartEl.parentElement ?? chartEl;
    const hostRect = hostEl.getBoundingClientRect();
    const pane = window.chartProbe.chart.panes()[paneIndex];
    const paneTop = (pane?.getHTMLElement()?.getBoundingClientRect().top ?? hostRect.top) - hostRect.top;
    const height = pane?.getHeight() ?? 0;
    const series = pane?.getSeries()[0];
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
  }, { paneIndex, value });
}

async function openSubpaneDrawings(page: Page, scenario: Scenario) {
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
