import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { chartHead, chartPriceRow } from "./chart-head";
import { headWords } from "./fixtures/head-words";
import { cell, DEFAULT_LAYOUT_ID, expect, openChart, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const TODAY = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const CANVAS_WIDTH_SHARE = 0.25;
const CANVAS_SIDE_WIDTH = 116;
const NAME_MIN_WIDTH = 40;

const CASES = [
  { title: "280px 정규장 창도 등락률을 보인다", frame: 280, regularHoursOnly: true, previous: 35_000, close: 35_650, visible: ["35,650", "+1.86%"] },
  { title: "280px 창도 일곱 자리 가격의 등락률을 보인다", frame: 280, regularHoursOnly: false, previous: 1_000_000, close: 1_234_000, visible: ["1,234,000", "+23.40%"] },
  { title: "301px 창은 일곱 자리 가격과 등락률을 보인다", frame: 301, regularHoursOnly: false, previous: 1_000_000, close: 1_234_000, visible: ["1,234,000", "+23.40%"] },
  { title: "510px 창은 주기 단추를 접어 일곱 자리 가격과 등락폭, 등락률을 모두 보인다", frame: 510, regularHoursOnly: false, previous: 1_000_000, close: 1_234_000, visible: ["1,234,000", "+234,000", "+23.40%"] },
];

for (const { title, frame, regularHoursOnly, previous, close, visible } of CASES) {
  test(title, async ({ page, scenario }) => {
    await page.setViewportSize({ width: Math.max(1200, frame / CANVAS_WIDTH_SHARE + CANVAS_SIDE_WIDTH), height: 800 });
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: { ...SAVED_CHART_BASE_SETTINGS, indicators: [], panels: [], compare: [], regularHoursOnly } };
    scenario.documents.saveLayout({ ...layout, windows: [chart], placement: { v: 1, dock: null, canvas: { rects: { "cell-0": { x: 0.02, y: 0.02, w: CANVAS_WIDTH_SHARE, h: 0.9 } }, order: ["cell-0"] } }, revision: layout.revision + 1 });
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
    const bars = [previous, close].map((price, i) => ({ t: TODAY - (1 - i) * 86_400, o: price, h: price, l: price, c: price, v: 1_000 }));
    scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930", { body: { symbol: "005930", venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null } });
    scenario.reply((url) => url.pathname === "/api/symbols/005930/day-summary", { body: { symbol: "005930", venue: "combined", price: close, previousClose: previous, open: close, high: close, low: close, volume: 1_000, tradeValueWon: null, t: TODAY } });
    await openChart(page);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect.poll(async () => {
      const words = await headWords(chartPriceRow(page));
      return { frame: Math.round(words.frameWidth), cut: words.cut, visible: words.visible };
    }).toEqual({ frame, cut: [], visible });
    expect((await chartHead(page).locator("[data-inline-symbol-trigger]").boundingBox())!.width).toBeGreaterThanOrEqual(NAME_MIN_WIDTH);
    const { rowWidth, nameWidth, widths } = await headWords(chartPriceRow(page));
    console.log(title, JSON.stringify({ rowWidth, nameWidth, widths }));
  });
}
