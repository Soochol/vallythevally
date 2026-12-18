import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import { toChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { saveShot } from "./group-replay-fixture";
import { expect, type Scenario } from "./harness";
import { CODE, openOrder, openOrderWindow, ordersOn, SETTINGS, test, tradingApi, win } from "./order-window";

test.use({ clockStart: "20261123140000" });

const MIDNIGHT = Date.parse("2026-11-23T00:00:00+09:00") / 1000;
const at = (hour: number, minute: number) => MIDNIGHT + hour * 3600 + minute * 60;
const BARS: Bar[] = Array.from({ length: 30 }, (_, i) => ({ t: at(8, 30 + i * 5), o: 70_000, h: 70_300, l: 69_800, c: 70_100, v: 1_000 }));
const DAY: BookReplayDay = {
  symbol: CODE,
  date: "20261123",
  coverage: "collected",
  previousClose: 70_000,
  covered: [[540, 560], [570, 620]],
  books: [
    {
      minute: 540,
      asks: Array.from({ length: 10 }, (_, i): [number, number] => [70_300 + i * 100, 100 + i]),
      bids: Array.from({ length: 10 }, (_, i): [number, number] => [70_200 - i * 100, 200 + i]),
      totalAsk: 1_234,
      totalBid: 2_345,
    },
  ],
  trades: [[540, 32_410, 70_200, -15], [540, 32_420, 70_300, 25]],
};
const MAX_SHIFT_PX = 1;
const replayToggle = (page: Page) => page.getByTestId("chart-replay-toggle");
const book = (page: Page) => page.getByTestId("book-window");

async function pointAt(page: Page, time: number) {
  const point = await page.evaluate((time) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(time);
    const box = probe.chart.chartElement().getBoundingClientRect();
    return { x: box.x + x!, y: box.y + box.height * 0.5 };
  }, toChartTime(time));
  await page.mouse.move(point.x, point.y);
}

async function open(page: Page, scenario: Scenario, density: string) {
  await page.addInitScript(installChartProbe);
  await page.addInitScript((value) => localStorage.setItem("vally.density", value), density);
  ordersOn(scenario);
  tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 12)]);
  const checkpoint = (minute: number) => ({ minute, open: null, high: null, low: null, close: null, volume: 0, cumVol: 0, cumVal: 0, cumBuyQty: 0, cumSellQty: 0, dayOpen: 70_000, dayHigh: 70_900, dayLow: 69_500, totalAsk: null, totalBid: null, programNetQty: null, programNetAmtMillion: null, singlePrice: false });
  scenario.reply((url) => url.pathname === "/api/bars", { body: { symbol: CODE, venue: "combined", period: "5m", bars: BARS, current: null, nextBefore: at(8, 25), seq: null } });
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/days`, { body: { symbol: CODE, days: [DAY.date] } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, { body: DAY });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/meta`, { body: { symbol: CODE, date: "20261123", coverage: "collected", resolution: "minute", spanMinutes: 1, previousClose: 70_000, covered: DAY.covered, gapsMs: [], spans: [], minutes: [checkpoint(540), checkpoint(541)] } });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) => [
    ...windows.map((window) => (window.kind === "chart" ? { ...window, period: "5m" as const, chartSettings: { ...SETTINGS, visibleBars: 40 } } : window)),
    { id: "book-0", link: null, kind: "book" as const },
  ]);
  await expect(book(page).getByTestId("price-ladder").locator(".mw-lr").first()).toBeVisible();
}

interface Layout { readonly rows: readonly number[]; readonly head: number; readonly headHeight: number; readonly footer: number; readonly footerLimit: number; readonly lockOrQuantity: number | null }

const layoutOf = (page: Page, root: "book" | "order") => (root === "book" ? book(page) : win(page)).evaluate((el, which): Layout => {
  const top = (node: Element | null) => node?.getBoundingClientRect().top ?? -1;
  const ladder = el.querySelector('[data-testid="price-ladder"]');
  const lines = ladder ? [...ladder.children].filter((child) => child.classList.contains("mw-lr")) : [];
  const headEl = el.querySelector(which === "book" ? ".mw-lhead" : ".od-colhead");
  const headRect = headEl?.getBoundingClientRect() ?? null;
  const footerRect = el.querySelector(".mw-footer")?.getBoundingClientRect() ?? null;
  const statusRect = el.querySelector(".mw-status-slot")?.getBoundingClientRect() ?? null;
  const bottomLimit = statusRect ? statusRect.top : el.getBoundingClientRect().bottom;
  const qty = el.querySelector('[data-testid="order-quantity-row"], [data-testid="order-replay-lock"]');
  return {
    rows: lines.map(top),
    head: headRect?.top ?? -1,
    headHeight: headRect?.height ?? 0,
    footer: footerRect?.top ?? -1,
    footerLimit: bottomLimit - (footerRect?.height ?? 0),
    lockOrQuantity: qty ? top(qty) : null,
  };
}, root);

const shiftFrom = (before: Layout, after: Layout): number => {
  if (before.rows.length !== after.rows.length) return Number.POSITIVE_INFINITY;
  const expectedOffset = before.head === -1 && after.head !== -1 ? after.headHeight : 0;
  const rowShifts = before.rows.map((value, index) => Math.abs(after.rows[index]! - value - expectedOffset));
  const headShift = before.head === -1 && after.head !== -1 ? 0 : Math.abs(before.head - after.head);
  const expectedFooter = Math.min(before.footer + expectedOffset, after.footerLimit);
  return Math.max(0, ...rowShifts, headShift, Math.abs(after.footer - expectedFooter), Math.abs((before.lockOrQuantity ?? 0) - (after.lockOrQuantity ?? 0)));
};

for (const density of ["nano", "compact", "normal", "spacious"]) {
  test(`호가 복기를 켜고 봉을 가리키고 끌 때 ${density} 밀도의 10호가창과 호가주문창 줄은 ${MAX_SHIFT_PX}px도 움직이지 않는다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, scenario, density);
    const off = { book: await layoutOf(page, "book"), order: await layoutOf(page, "order") };
    expect(off.order.rows).toHaveLength(20);
    const steady = async (label: string) => {
      for (const root of ["book", "order"] as const) {
        await expect.poll(async () => shiftFrom(off[root], await layoutOf(page, root)), { message: `${root} ${label}` }).toBeLessThanOrEqual(MAX_SHIFT_PX);
        console.log(`${density} ${root} ${label}: 최대 이동 ${shiftFrom(off[root], await layoutOf(page, root))}px`);
      }
    };

    await saveShot(page, `group-replay-10-${density}-before`);
    await replayToggle(page).click();
    await expect(win(page)).toHaveAttribute("data-replay-locked", "");
    await expect(win(page).getByTestId("order-replay-lock")).toBeVisible();
    await steady("복기 켬");

    await pointAt(page, at(9, 0));
    await expect(win(page)).toHaveAttribute("data-replay", "past");
    await expect(book(page)).toHaveAttribute("data-replay", "past");
    await expect(win(page).getByTestId("replay-head-time")).toHaveText("11/23 09:04:59");
    await steady("봉 가리킴");
    await saveShot(page, `group-replay-10-${density}-after`);

    await win(page).getByTestId("order-replay-exit").click();
    await expect(win(page)).not.toHaveAttribute("data-replay-locked", "");
    await expect(win(page).getByTestId("order-quantity-row")).toBeVisible();
    await steady("복기 끔");
  });
}

test("수집이 끊긴 구간에서는 열 머리에 시각과 경고 표시가 남고 앞뒤 보기 단추가 그 분으로 옮긴다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  await open(page, scenario, "compact");
  await replayToggle(page).click();
  await pointAt(page, at(9, 20));
  for (const root of [book(page), win(page)]) {
    await expect(root.getByTestId("replay-head-time")).toHaveText("11/23 09:24:59");
    await expect(root.getByTestId("replay-head-time")).toHaveAttribute("data-gap", "");
    await expect(root.getByTestId("replay-gap-range")).toHaveText("09:21 ~ 09:30");
    await expect(root.getByTestId("replay-gap-before")).toHaveText("09:20 보기");
    await expect(root.getByTestId("replay-gap-after")).toHaveText("09:30 보기");
  }
  await book(page).getByTestId("replay-gap-before").click();
  await expect(win(page).getByTestId("replay-head-time")).toHaveText("11/23 09:20:59");
  await expect(win(page).getByTestId("order-replay-lock")).toBeVisible();
});
