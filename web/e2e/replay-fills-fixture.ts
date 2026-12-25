import type { Locator, Page } from "@playwright/test";
import type { TradingExecution } from "../src/api/generated/TradingExecution";
import { HISTORY_CLOCK_RATE } from "./fixtures/journal-direct";
import { expect, type Scenario } from "./harness";
import { type Api, engineClockRateOn } from "./order-window";
import { canvasGrid, chartWindow, clockOf, CLOCK_START, DATE, frame, GROUP_B, groupWindows, openPlan, type Plan, scrubberOf, secondOf } from "./group-replay-fixture";

export const TODAY = CLOCK_START.slice(0, 8);
export const CHART = "cell-1";
const TICK_ARROW_SEC = 10;
const TICK_SHIFT_ARROW_SEC = 60;

export const hynix = (orderNo: string, side: "buy" | "sell", quantity: number, price: number, time: string): TradingExecution =>
  ({ orderNo, code: GROUP_B.code, name: GROUP_B.name, side, quantity, price, time, venue: "krx" });

export const SEQUENCE: TradingExecution[] = [
  hynix("0000101", "buy", 2, 190_000, "090110"),
  hynix("0000102", "buy", 3, 190_000, "090120"),
  hynix("0000103", "buy", 5, 190_200, "090220"),
  hynix("0000104", "sell", 4, 190_300, "090410"),
  hynix("0000105", "sell", 6, 190_400, "090610"),
];

export const BOUGHT_TODAY: TradingExecution[] = [hynix("0000201", "buy", 3, 191_000, "090500")];

export const heldNow = (quantity: number, averagePrice: number) => ({
  quantity,
  sellableQuantity: quantity,
  averagePrice,
  currentPrice: GROUP_B.base,
  evaluationProfit: Math.round((GROUP_B.base - averagePrice) * quantity),
  profitRateCenti: Math.round(((GROUP_B.base - averagePrice) * 10_000) / averagePrice),
});

export interface Shown { readonly side: string; readonly price: number; readonly quantity: number }

export const WIDE_CHART: Plan = {
  windows: [chartWindow(CHART, GROUP_B)],
  rows: [[CHART]],
  rects: { [CHART]: { x: 0, y: 0, w: 1, h: 1 } },
  viewport: { width: 2000, height: 700 },
};

export const rowPlan = (width: number): Plan => {
  const [book, order] = groupWindows(GROUP_B, "b");
  const rows = [[CHART, book!.id, order!.id]];
  return { windows: [chartWindow(CHART, GROUP_B), book!, order!], rows, rects: canvasGrid(rows).rects, viewport: { width, height: 900 } };
};

const NARROW_VIEWPORT = { width: 2000, height: 900 };
const NARROW_CANVAS_WIDTH = 1878;
const WINDOW_BORDERS = 2;

export const narrowPlan = (bookWidth: number): Plan => {
  const [book] = groupWindows(GROUP_B, "b");
  return {
    windows: [chartWindow(CHART, GROUP_B), book!],
    rows: [[CHART, book!.id]],
    rects: { [CHART]: { x: 0, y: 0, w: 0.5, h: 1 }, [book!.id]: { x: 0.6, y: 0, w: (bookWidth + WINDOW_BORDERS) / NARROW_CANVAS_WIDTH, h: 1 } },
    viewport: NARROW_VIEWPORT,
  };
};

export const HOLDING_PLAN: Plan = (() => {
  const [book, order] = groupWindows(GROUP_B, "b");
  const rows = [[CHART, book!.id], [order!.id]];
  return { windows: [chartWindow(CHART, GROUP_B), book!, order!], rows, rects: canvasGrid(rows).rects, viewport: { width: 1600, height: 1400 } };
})();

export interface FillsOptions {
  readonly history?: Record<string, TradingExecution[]>;
  readonly holdings?: { readonly quantity: number; readonly averagePrice: number };
  readonly plan?: Plan;
  readonly arrange?: (api: Api) => void;
}

export async function openFills(page: Page, scenario: Scenario, { history = { [TODAY]: BOUGHT_TODAY, [DATE]: SEQUENCE }, holdings = { quantity: 3, averagePrice: 191_000 }, plan, arrange = () => undefined }: FillsOptions = {}): Promise<Api> {
  return openPlan(page, scenario, plan, (api) => {
    engineClockRateOn(scenario, HISTORY_CLOCK_RATE);
    api.history = history;
    api.holdings = api.holdings.map((holding) => (holding.code === GROUP_B.code ? { ...holding, ...heldNow(holdings.quantity, holdings.averagePrice) } : holding));
    arrange(api);
  });
}

export interface ChartMark { readonly t: number; readonly side: string; readonly quantity: number }

export const chartMarksOf = (page: Page): Promise<ChartMark[]> =>
  frame(page, CHART).evaluate((root) => {
    const raw = root.querySelector("[data-fill-marks]")?.getAttribute("data-fill-marks");
    return raw === null || raw === undefined ? [] : (JSON.parse(raw) as ChartMark[]);
  });

export const dotSecondsOf = (page: Page): Promise<number[]> =>
  frame(page, CHART).getByTestId("replay-fill-dot").evaluateAll((dots) => dots.map((dot) => Number(dot.getAttribute("data-second"))));

export const shownIn = (root: Locator): Promise<Shown[]> =>
  root.getByTestId("ladder-fill").evaluateAll((marks) =>
    marks.map((mark) => ({ side: mark.getAttribute("data-side") ?? "", price: Number(mark.getAttribute("data-price")), quantity: Number(mark.getAttribute("data-quantity")) })).sort((a, b) => b.price - a.price || a.side.localeCompare(b.side)),
  );

export async function seekTick(page: Page, second: number): Promise<void> {
  const scrubber = scrubberOf(page, CHART);
  const clock = clockOf(page, CHART);
  const start = Number(await scrubber.getAttribute("aria-valuemin"));
  expect((second - start) % TICK_ARROW_SEC).toBe(0);
  await scrubber.focus();
  let at = await secondOf(clock);
  if (second < at) {
    await page.keyboard.press("Home");
    at = start;
    await expect(clock).toHaveAttribute("data-second", String(at));
  }
  for (const [key, step] of [["Shift+ArrowRight", TICK_SHIFT_ARROW_SEC], ["ArrowRight", TICK_ARROW_SEC]] as const) {
    while (second - at >= step) {
      await page.keyboard.press(key);
      at += step;
      await expect(clock).toHaveAttribute("data-second", String(at));
    }
  }
}
