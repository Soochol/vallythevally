import { canvasWindow, DEFAULT_LAYOUT_ID, expect, openChart, test } from "./harness";
import { serveEmptyProgramTrades, serveEmptyTrades } from "./fixtures/empty-trades";
import { minWindowSize } from "../src/layout/canvas/geometry";

const VIEWPORTS = [
  { name: "높은 화면", size: { width: 1920, height: 1080 }, tapeBelowOrder: true },
  { name: "낮은 화면", size: { width: 1440, height: 800 }, tapeBelowOrder: false },
] as const;

for (const { name, size, tapeBelowOrder } of VIEWPORTS) {
  test(`저장한 레이아웃이 없는 계정은 ${name}에서 차트·호가주문·체결 둘·관심종목으로 시작한다`, async ({ page, scenario }) => {
    scenario.documents.deleteLayout(DEFAULT_LAYOUT_ID);
    serveEmptyTrades(scenario);
    serveEmptyProgramTrades(scenario);
    await page.setViewportSize(size);
    await openChart(page, "/chart");
    await expect(page.locator("[data-canvas-window]")).toHaveCount(5);
    const box = async (id: string) => (await canvasWindow(page, id).boundingBox())!;
    const order = await box("order");
    const trades = await box("trades");
    const program = await box("program");
    const watchlist = await box("watchlist");

    if (tapeBelowOrder) expect(order.height).toBeCloseTo(minWindowSize("order").h, 0);
    expect((await box("cell-0")).x + (await box("cell-0")).width).toBeLessThan(order.x);
    expect(program.x + program.width).toBeLessThan(watchlist.x);
    if (tapeBelowOrder) {
      expect(trades.y).toBeGreaterThanOrEqual(order.y + order.height);
      expect(program.y).toBe(trades.y);
    } else {
      expect(trades.x).toBeGreaterThanOrEqual(order.x + order.width);
      expect(program.y).toBeGreaterThanOrEqual(trades.y + trades.height);
    }
  });
}
