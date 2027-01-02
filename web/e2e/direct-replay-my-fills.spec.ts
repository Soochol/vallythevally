import type { Locator, Page } from "@playwright/test";
import { canvasWidthAt } from "./canvas-width";
import { fillDaysAsked } from "./fixtures/journal-direct";
import {
  atSec, barOf, bookOf, chartRegion, clickTimelineAtSecond, clockOf, CLOCK_START, DATE, frame, generateDay, GROUP_B, MIDNIGHT, openExplore, orderOf, playOf, pointAtBar, saveShot, secOfDay, secondOf,
} from "./group-replay-fixture";
import { judgeFillMarks } from "./fill-mark-judgement";
import { canvasWindow, expect } from "./harness";
import { accountData, holdExecutionDay, type KiwoomRow, ordersOn, otherAccount, SECOND_ACCOUNT, test } from "./order-window";
import { BOUGHT_TODAY, CHART, chartMarksOf, dotSecondsOf, hynix, narrowPlan, openFills, HOLDING_PLAN, rowPlan, type Shown, seekTick, shownIn, TODAY, WIDE_CHART } from "./replay-fills-fixture";

test.use({ clockStart: CLOCK_START });

const EXPLORE_MINUTE_END = 59;

async function pointMinute(page: Page, hour: number, minute: number): Promise<void> {
  await pointAtBar(page, CHART, atSec(hour, minute));
  await expect(clockOf(page, CHART)).toHaveAttribute("data-second", String(secOfDay(hour, minute, EXPLORE_MINUTE_END)));
}

const markRowsOf = (root: Locator): Promise<{ price: string | null; title: string | null }[]> =>
  root.getByTestId("ladder-mark").evaluateAll((marks) => marks.map((mark) => ({ price: mark.closest(".mw-lr")?.getAttribute("data-price") ?? null, title: mark.getAttribute("title") })));

async function expectThen(order: Locator, quantity: number, averagePrice: number): Promise<void> {
  await expect(order.getByTestId("summary-then-badge")).toHaveText("당시");
  await expect(order.getByTestId("summary-quantity").locator("b")).toHaveText(`${quantity.toLocaleString("ko-KR")}주`);
  await expect(order.getByTestId("summary-average").locator("b")).toHaveText(averagePrice.toLocaleString("ko-KR"));
  const price = Number(await order.locator(".mw-lr[data-current]").getAttribute("data-price"));
  const won = Math.round((price - averagePrice) * quantity);
  await expect(order.getByTestId("summary-profit")).toContainText(`${Math.abs(won).toLocaleString("ko-KR")}원`);
}

const WINDOWED_TICK_SEQUENCE = [
  hynix("0000101", "buy", 2, 190_000, "090118"),
  hynix("0000102", "buy", 3, 190_000, "090120"),
  hynix("0000103", "buy", 5, 190_200, "090409"),
  hynix("0000104", "sell", 4, 190_300, "090410"),
];

test("틱 재생에서 시각을 앞뒤로 옮기면 호가 줄 체결은 잔상 창 안에서만 보이고 지나면 사라지며 머리 당시 줄은 당일 누적을 유지한다", async ({ page, scenario }) => {
  await openFills(page, scenario, { history: { [TODAY]: BOUGHT_TODAY, [DATE]: WINDOWED_TICK_SEQUENCE } });
  await openExplore(page, CHART);
  await clickTimelineAtSecond(page, CHART, secOfDay(9, 1, 30));
  await playOf(page, CHART).click();
  await expect(barOf(page, CHART)).toHaveAttribute("data-mode", "tick");
  await playOf(page, CHART).click();
  await expect(playOf(page, CHART)).toHaveAttribute("data-playing", "false");

  const book = bookOf(page, "book-b");
  const order = orderOf(page, "order-b");
  const roots = [book, order];
  const expectShown = async (expected: Shown[]) => {
    for (const root of roots) await expect.poll(() => shownIn(root)).toEqual(expected);
  };
  await seekTick(page, secOfDay(9, 0, 50));
  await expectShown([]);
  await expect(order.getByTestId("summary-then-fills")).toHaveCount(0);

  await seekTick(page, secOfDay(9, 1, 20));
  await expectShown([{ side: "buy", price: 190_000, quantity: 5 }]);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 5주 · 2건");
  await expect(order.getByTestId("summary-then-fills-sell")).toHaveCount(0);

  await seekTick(page, secOfDay(9, 1, 30));
  await expectShown([]);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 5주 · 2건");

  await seekTick(page, secOfDay(9, 4, 10));
  await expectShown([{ side: "sell", price: 190_300, quantity: 4 }, { side: "buy", price: 190_200, quantity: 5 }]);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 3건");
  await expect(order.getByTestId("summary-then-fills-sell")).toHaveText("매도 4주 · 1건");

  for (const root of roots) {
    for (const mark of await root.getByTestId("ladder-fill").all()) {
      const side = await mark.getAttribute("data-side");
      const price = await mark.getAttribute("data-price");
      const [markBox, priceBox] = await Promise.all([mark.boundingBox(), root.locator(`.mw-lr[data-price="${price}"] .mw-px`).first().boundingBox()]);
      const markCenter = markBox!.x + markBox!.width / 2;
      const priceCenter = priceBox!.x + priceBox!.width / 2;
      if (side === "buy") expect(markCenter).toBeGreaterThan(priceCenter);
      else expect(markCenter).toBeLessThan(priceCenter);
    }
    expect(await root.getByTestId("ladder-fill").count()).toBe(2);
  }

  await seekTick(page, secOfDay(9, 1, 20));
  await expectShown([{ side: "buy", price: 190_000, quantity: 5 }]);
  await seekTick(page, secOfDay(9, 0, 50));
  await expectShown([]);
  await expect(order.getByTestId("summary-then-fills")).toHaveCount(0);
  await saveShot(page, "replay-my-fills-1-ladder");
});

test("탐색 중에는 차트와 시간 막대에 그날 체결이 모두 보이고 틱 재생 중에는 현재까지만 보이며 점을 누르면 틱은 그 초로 탐색은 그 초가 든 분의 봉으로 간다", async ({ page, scenario }) => {
  await openFills(page, scenario, { plan: WIDE_CHART });
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  await expect.poll(() => chartMarksOf(page)).toEqual([
    { t: atSec(9, 1), side: "buy", quantity: 5 },
    { t: atSec(9, 2), side: "buy", quantity: 5 },
    { t: atSec(9, 4), side: "sell", quantity: 4 },
    { t: atSec(9, 6), side: "sell", quantity: 6 },
  ]);
  const dotSeconds = [secOfDay(9, 1, 10), secOfDay(9, 1, 20), secOfDay(9, 2, 20), secOfDay(9, 4, 10), secOfDay(9, 6, 10)];
  await expect.poll(() => dotSecondsOf(page)).toEqual(dotSeconds);

  await frame(page, CHART).locator(`[data-testid="replay-fill-dot"][data-second="${secOfDay(9, 4, 10)}"]`).click();
  await expect(clockOf(page, CHART)).toHaveAttribute("data-second", String(secOfDay(9, 4, 59)));
  await expect(barOf(page, CHART)).toHaveAttribute("data-mode", "explore");

  await playOf(page, CHART).click();
  await expect(barOf(page, CHART)).toHaveAttribute("data-mode", "tick");
  await playOf(page, CHART).click();
  await expect(playOf(page, CHART)).toHaveAttribute("data-playing", "false");
  await seekTick(page, secOfDay(9, 3, 10));
  await expect.poll(() => chartMarksOf(page)).toEqual([{ t: atSec(9, 1), side: "buy", quantity: 5 }, { t: atSec(9, 2), side: "buy", quantity: 5 }]);
  await expect.poll(() => dotSecondsOf(page)).toEqual(dotSeconds.slice(0, 3));
  await seekTick(page, secOfDay(9, 5, 10));
  await expect.poll(() => chartMarksOf(page)).toHaveLength(3);
  await expect.poll(() => dotSecondsOf(page)).toEqual(dotSeconds.slice(0, 4));

  await frame(page, CHART).locator(`[data-testid="replay-fill-dot"][data-second="${secOfDay(9, 2, 20)}"]`).click();
  await expect(clockOf(page, CHART)).toHaveAttribute("data-second", String(secOfDay(9, 2, 20)));
  await expect(barOf(page, CHART)).toHaveAttribute("data-mode", "tick");
  await expect.poll(() => chartMarksOf(page)).toHaveLength(2);
  await expect.poll(() => dotSecondsOf(page)).toEqual(dotSeconds.slice(0, 3));
  await saveShot(page, "replay-my-fills-2-chart-dots");
});

test("최고가 봉에서 팔고 최저가 봉에서 사면 최고·최저 화살표와 글자가 매매 세모 옆으로 비키고 체결 표시가 나타나도 y축은 그대로다", async ({ page, scenario }) => {
  const { bars1m } = generateDay(GROUP_B);
  const highest = Math.max(...bars1m.map((bar) => bar.h));
  const lowest = Math.min(...bars1m.map((bar) => bar.l));
  const timeOf = (bar: { t: number }) => {
    const second = bar.t - MIDNIGHT + 10;
    return [Math.floor(second / 3600), Math.floor(second / 60) % 60, second % 60].map((part) => String(part).padStart(2, "0")).join("");
  };
  const peak = bars1m.find((bar) => bar.h === highest)!;
  const trough = bars1m.find((bar) => bar.l === lowest)!;
  const settings = WIDE_CHART.windows.map((entry) => (entry.kind === "chart" ? { ...entry, chartSettings: { ...entry.chartSettings!, showExtremes: true } } : entry));
  const held = holdExecutionDay(scenario, DATE);
  await openFills(page, scenario, {
    plan: { ...WIDE_CHART, windows: settings },
    history: { [TODAY]: BOUGHT_TODAY, [DATE]: [hynix("0000101", "buy", 5, lowest, timeOf(trough)), hynix("0000102", "sell", 5, highest, timeOf(peak))] },
  });
  await openExplore(page, CHART);
  await pointMinute(page, 9, 9);
  await held.received;
  const extremes = () => frame(page, CHART).evaluate((root) => ["high", "low"].map((side) => {
    const tag = root.querySelector(`.chart-extreme[data-extreme=${side}]`)!;
    const pane = tag.parentElement!.getBoundingClientRect();
    const at = new DOMMatrix(getComputedStyle(tag).transform);
    const x = pane.x + at.e;
    const price = pane.y + at.f;
    const sidewaysGap = (box: DOMRect) => Math.max(box.left - x, x - box.right);
    const arrow = tag.querySelector(":scope > i")!.getBoundingClientRect();
    const label = tag.querySelector(":scope > span")!.getBoundingClientRect();
    return {
      price,
      arrow: sidewaysGap(arrow),
      label: sidewaysGap(label),
      reach: side === "high" ? price - label.top : label.bottom - price,
      shown: getComputedStyle(tag).visibility === "visible",
    };
  }));
  await expect(async () => {
    for (const tag of await extremes()) expect(tag.label).toBeLessThan(0);
  }).toPass();
  const before = await extremes();
  expect(await chartMarksOf(page)).toEqual([]);
  held.release();
  await expect.poll(() => chartMarksOf(page)).toHaveLength(2);
  const TRADE_ARROW_HALF_WIDTH = 4;
  const LABEL_LANE = 17;
  await expect(async () => {
    for (const tag of await extremes()) {
      expect(tag.shown).toBe(true);
      expect(tag.arrow).toBeGreaterThan(TRADE_ARROW_HALF_WIDTH);
      expect(tag.label).toBeGreaterThan(tag.arrow);
      expect(tag.reach).toBeLessThanOrEqual(LABEL_LANE + 0.5);
    }
  }).toPass();
  const after = await extremes();
  for (const [index, tag] of after.entries()) expect(tag.price).toBe(before[index]!.price);
  await saveShot(page, "replay-my-fills-extremes");
});

test("호가 복기의 평단가 점은 그 시각의 평단가 줄에 찍히고 일부 매도에는 그대로이며 모두 팔면 사라지고 복기를 끄면 지금 계좌 값으로 돌아온다", async ({ page, scenario }) => {
  await openFills(page, scenario, { plan: HOLDING_PLAN });
  const order = orderOf(page, "order-b");
  await expect.poll(() => markRowsOf(order)).toEqual([{ price: "191000", title: "평단가" }]);
  await expect(order.getByTestId("summary-then-badge")).toHaveCount(0);

  await openExplore(page, CHART);
  await pointMinute(page, 9, 0);
  await expect(order.getByTestId("summary-then-badge")).toHaveText("당시");
  await expect(order.getByTestId("ladder-mark")).toHaveCount(0);
  await expect(order.getByTestId("summary-none")).toHaveText("보유 없음");

  await pointMinute(page, 9, 1);
  await expect.poll(() => markRowsOf(order)).toEqual([{ price: "190000", title: "당시 평단가" }]);
  await expectThen(order, 5, 190_000);
  await pointMinute(page, 9, 2);
  await expect.poll(() => markRowsOf(order)).toEqual([{ price: "190100", title: "당시 평단가" }]);
  await expectThen(order, 10, 190_100);
  await pointMinute(page, 9, 4);
  await expect.poll(() => markRowsOf(order)).toEqual([{ price: "190100", title: "당시 평단가" }]);
  await expectThen(order, 6, 190_100);
  await pointMinute(page, 9, 6);
  await expect(order.getByTestId("ladder-mark")).toHaveCount(0);
  await expect(order.getByTestId("summary-none")).toHaveText("보유 없음");
  await expect(order.getByTestId("summary-then-badge")).toHaveText("당시");
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 3건");
  await expect(order.getByTestId("summary-then-fills-sell")).toHaveText("매도 10주 · 2건");
  await expect(order.getByTestId("ladder-fill")).toHaveCount(0);

  await order.getByTestId("order-replay-exit").click();
  await expect(order.getByTestId("summary-then-badge")).toHaveCount(0);
  await expect(order.getByTestId("summary-then-fills")).toHaveCount(0);
  await expect.poll(() => markRowsOf(order)).toEqual([{ price: "191000", title: "평단가" }]);
  await expect(order.getByTestId("summary-quantity").locator("b")).toHaveText("3주");
  await expect(order.getByTestId("summary-average").locator("b")).toHaveText("191,000");
});

const orderRow = (orderNo: string, side: "buy" | "sell", quantity: number, price: number, orderedAt: string, rest: KiwoomRow = {}): KiwoomRow => ({
  ord_no: orderNo,
  stk_cd: `A${GROUP_B.code}`,
  trde_tp: "보통",
  io_tp_nm: side === "buy" ? "현금매수" : "현금매도",
  ord_qty: String(quantity),
  ord_uv: String(price),
  cnfm_qty: "0",
  acpt_tp: "접수",
  ord_tm: orderedAt,
  ori_ord: "0000000",
  cntr_qty: "0",
  cntr_uv: "0",
  mdfy_cncl: "",
  cnfm_tm: "",
  ...rest,
});

const chipsIn = (root: Locator): Promise<{ side: string | null; price: number; title: string | null; text: string | null }[]> =>
  root.getByTestId("order-chip").evaluateAll((chips) => chips.map((chip) => ({ side: chip.getAttribute("data-side"), price: Number(chip.getAttribute("data-price")), title: chip.getAttribute("title"), text: chip.textContent })));

test("호가 복기 시각에 걸려 있던 내 주문은 호가주문창에 수량으로 보이고 체결되거나 취소된 시각이 지나면 사라지며 되감으면 다시 보인다", async ({ page, scenario }) => {
  await openFills(page, scenario, {
    history: { [TODAY]: BOUGHT_TODAY, [DATE]: [hynix("0000101", "buy", 5, 190_000, "090030")] },
    arrange: (api) => {
      api.orderRows = {
        [DATE]: [
          orderRow("0000101", "buy", 5, 190_000, "09:00:30", { cntr_qty: "5", cntr_uv: "190000" }),
          orderRow("0000102", "sell", 4, 190_200, "09:01:30"),
          orderRow("0000103", "sell", 4, 190_200, "09:03:10", { mdfy_cncl: "취소", ori_ord: "0000102", cnfm_qty: "4" }),
        ],
      };
      api.dayFills = {
        [DATE]: [
          { ord_no: "0000101", cntr_qty: "2", cntr_uv: "190000", cntr_tm: "09:01:57" },
          { ord_no: "0000101", cntr_qty: "3", cntr_uv: "190000", cntr_tm: "09:01:59" },
        ],
      };
    },
  });
  const order = orderOf(page, "order-b");
  const resting = (side: string, price: number, quantity: number) => ({ side, price, title: "당시 미체결 주문", text: String(quantity) });
  await expect(order.getByTestId("order-chip")).toHaveCount(1);

  await openExplore(page, CHART);
  await pointMinute(page, 9, 0);
  await expect.poll(() => chipsIn(order)).toEqual([resting("buy", 190_000, 5)]);
  await expect.poll(() => shownIn(order)).toEqual([]);

  await pointMinute(page, 9, 1);
  await expect.poll(() => chipsIn(order)).toEqual([resting("sell", 190_200, 4)]);
  await expect.poll(() => shownIn(order)).toEqual([{ side: "buy", price: 190_000, quantity: 5 }]);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 5주 · 2건");
  await order.getByTestId("order-chip").click({ button: "right" });
  await expect(page.getByText("이 가격 모두 취소")).toHaveCount(0);

  await pointMinute(page, 9, 3);
  await expect.poll(() => chipsIn(order)).toEqual([]);
  await expect.poll(() => shownIn(order)).toEqual([]);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 5주 · 2건");

  await pointMinute(page, 9, 0);
  await expect.poll(() => chipsIn(order)).toEqual([resting("buy", 190_000, 5)]);
  await saveShot(page, "replay-my-orders-1-resting");

  await order.getByTestId("order-replay-exit").click();
  await expect.poll(() => chipsIn(order).then((chips) => chips.map((chip) => chip.price))).toEqual([GROUP_B.openOrderPrice]);
});

const CARRIED: Record<string, ReturnType<typeof hynix>[]> = {
  "20261120": [hynix("0000090", "buy", 10, 190_000, "093000")],
  [DATE]: [hynix("0000101", "buy", 10, 190_200, "090220"), hynix("0000102", "sell", 5, 190_300, "090410")],
  [TODAY]: BOUGHT_TODAY,
};
const NOW_AVERAGE = 190_777;

test("복기하는 날 전부터 든 보유는 앞선 날 체결까지 반영해 그 시각의 평단가로 보인다", async ({ page, scenario, kiwoom }) => {
  await openFills(page, scenario, { plan: HOLDING_PLAN, history: CARRIED, holdings: { quantity: 18, averagePrice: NOW_AVERAGE } });
  const order = orderOf(page, "order-b");
  await openExplore(page, CHART);
  await pointMinute(page, 9, 1);
  await expect.poll(() => markRowsOf(order)).toEqual([{ price: "190000", title: "당시 평단가" }]);
  await expectThen(order, 10, 190_000);
  await pointMinute(page, 9, 2);
  await expectThen(order, 20, 190_100);
  await pointMinute(page, 9, 4);
  await expectThen(order, 15, 190_100);
  expect(fillDaysAsked(kiwoom)).toContain("20261120");
});

test("이력이 잘려 당시 평단가를 확정할 수 없으면 점이 없고 알 수 없음이 보이며 지금 평단가는 어디에도 나오지 않는다", async ({ page, scenario }) => {
  await openFills(page, scenario, { plan: HOLDING_PLAN, history: CARRIED, holdings: { quantity: 18, averagePrice: NOW_AVERAGE }, arrange: (api) => { api.servedFrom = "20261124"; } });
  const order = orderOf(page, "order-b");
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  await expect(order.getByTestId("summary-then-unknown")).toHaveText("당시 평단가를 알 수 없음");
  await expect(order.getByTestId("summary-then-unknown")).toBeVisible();
  await expect(order.getByTestId("summary-then-badge")).toHaveText("당시");
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 1건");
  await expect(order.getByTestId("ladder-mark")).toHaveCount(0);
  await expect(order.getByTestId("summary-average")).toHaveCount(0);
  await expect(order).not.toContainText(NOW_AVERAGE.toLocaleString("ko-KR"));
  await expect(bookOf(page, "book-b").getByTestId("ladder-mark")).toHaveCount(0);
});

test("체결 이력 응답이 붙잡혀 있어도 호가 복기와 재생이 그대로 되고 응답이 오면 체결 표시가 나타난다", async ({ page, scenario }) => {
  const held = holdExecutionDay(scenario, DATE);
  await openFills(page, scenario);
  const order = orderOf(page, "order-b");
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  await held.received;
  await expect(order.locator(".mw-lr")).toHaveCount(20);
  await expect(order.getByTestId("footer-clock")).toHaveAttribute("data-view", "replay");
  await expect(order.getByTestId("footer-clock")).toHaveText("11/25 09:03:59");
  expect(await shownIn(order)).toEqual([]);
  expect(await chartMarksOf(page)).toEqual([]);

  await playOf(page, CHART).click();
  await expect(playOf(page, CHART)).toHaveAttribute("data-playing", "true");
  const started = await secondOf(clockOf(page, CHART));
  await expect.poll(() => secondOf(clockOf(page, CHART))).toBeGreaterThan(started);
  await playOf(page, CHART).click();
  await expect(playOf(page, CHART)).toHaveAttribute("data-playing", "false");

  held.release();
  await seekTick(page, secOfDay(9, 2, 20));
  await expect.poll(() => shownIn(order)).toEqual([{ side: "buy", price: 190_200, quantity: 5 }]);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 3건");
  await expect.poll(() => chartMarksOf(page)).toHaveLength(2);
});

test("체결 이력 요청이 실패해도 호가 복기와 재생이 그대로 되고 체결 표시 없이 당시 평단가를 알 수 없다고 보인다", async ({ page, scenario }) => {
  const held = holdExecutionDay(scenario, DATE);
  await openFills(page, scenario, { plan: HOLDING_PLAN });
  const order = orderOf(page, "order-b");
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  await held.received;
  held.fail();
  await expect(order.getByTestId("summary-then-unknown")).toHaveText("당시 평단가를 알 수 없음");
  await expect(order.getByTestId("summary-then-unknown")).toBeVisible();
  await expect(order.locator(".mw-lr")).toHaveCount(20);
  expect(await shownIn(order)).toEqual([]);
  expect(await chartMarksOf(page)).toEqual([]);
  await expect(order.getByTestId("ladder-mark")).toHaveCount(0);

  await playOf(page, CHART).click();
  await expect(playOf(page, CHART)).toHaveAttribute("data-playing", "true");
  const started = await secondOf(clockOf(page, CHART));
  await expect.poll(() => secondOf(clockOf(page, CHART))).toBeGreaterThan(started);
  await playOf(page, CHART).click();
  await expect(order.getByTestId("summary-then-unknown")).toBeVisible();
});

test("새로고침한 뒤 같은 날을 다시 복기하면 이미 받은 확정일을 증권사에 다시 묻지 않는다", async ({ page, scenario, kiwoom }) => {
  await openFills(page, scenario);
  const order = orderOf(page, "order-b");
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 3건");
  await expect(order.getByTestId("summary-quantity").locator("b")).toHaveText("10주");
  const askedBefore = fillDaysAsked(kiwoom);
  expect(askedBefore).toContain(DATE);
  console.log(`새로고침 전 요청한 ord_dt ${askedBefore.length}건: ${[...new Set(askedBefore)].sort().join(",")}`);

  await page.reload();
  await expect(chartRegion(page, CHART)).toHaveAttribute("aria-busy", "false");
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 3건");
  await expect(order.getByTestId("summary-quantity").locator("b")).toHaveText("10주");
  const askedAfter = fillDaysAsked(kiwoom).slice(askedBefore.length);
  console.log(`새로고침 뒤 요청한 ord_dt ${askedAfter.length}건: ${[...new Set(askedAfter)].sort().join(",")}`);
  expect(askedAfter.filter((day) => day < TODAY)).toEqual([]);
});

const FIRST_ACCOUNT_SWITCH_DAY = [
  hynix("0000101", "buy", 5, 190_000, "090358"),
  hynix("0000102", "buy", 5, 190_200, "090359"),
];
const OTHER_ACCOUNT_DAY = [hynix("0000301", "buy", 7, 190_300, "090359")];

test("주문 계좌를 바꾸면 호가창·차트·시간 막대의 체결 표시가 그 계좌 것으로 바뀐다", async ({ page, scenario }) => {
  ordersOn(scenario, [otherAccount()], "01", "키 1");
  await openFills(page, scenario, {
    history: { [TODAY]: BOUGHT_TODAY, [DATE]: FIRST_ACCOUNT_SWITCH_DAY },
    arrange: (api) => {
      api.accounts[SECOND_ACCOUNT] = accountData({
        holdings: [{ ...api.holdings.find((holding) => holding.code === GROUP_B.code)!, quantity: 7, sellableQuantity: 7, averagePrice: 190_300 }],
        history: { [TODAY]: [], [DATE]: OTHER_ACCOUNT_DAY },
      });
    },
  });
  const order = orderOf(page, "order-b");
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  const first = [{ side: "buy", price: 190_200, quantity: 5 }, { side: "buy", price: 190_000, quantity: 5 }] satisfies Shown[];
  await expect.poll(() => shownIn(order)).toEqual(first);
  await expect.poll(() => shownIn(bookOf(page, "book-b"))).toEqual(first);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 2건");
  await expect.poll(() => dotSecondsOf(page)).toHaveLength(2);

  await canvasWindow(page, "order-b").getByTestId("account-label").click();
  await page.getByTestId("account-option").filter({ hasText: "위탁 2" }).click();
  const second = [{ side: "buy", price: 190_300, quantity: 7 }] satisfies Shown[];
  await expect.poll(() => shownIn(order)).toEqual(second);
  await expect.poll(() => shownIn(bookOf(page, "book-b"))).toEqual(second);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 7주 · 1건");
  await expect.poll(() => chartMarksOf(page)).toEqual([{ t: atSec(9, 3), side: "buy", quantity: 7 }]);
  await expect.poll(() => dotSecondsOf(page)).toEqual([secOfDay(9, 3, 59)]);
  await expectThen(order, 7, 190_300);

  await canvasWindow(page, "order-b").getByTestId("account-label").click();
  await page.getByTestId("account-option").filter({ hasText: "키 1" }).click();
  await expect.poll(() => shownIn(order)).toEqual(first);
  await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 2건");
  await expect.poll(() => dotSecondsOf(page)).toHaveLength(2);
});

interface Layout { readonly rows: readonly number[]; readonly head: number; readonly footer: number }

const layoutOf = (root: Locator): Promise<Layout> =>
  root.evaluate((el): Layout => {
    const top = (node: Element | null) => node?.getBoundingClientRect().top ?? -1;
    const ladder = el.querySelector('[data-testid="price-ladder"]');
    const lines = ladder ? [...ladder.children].filter((child) => child.classList.contains("mw-lr")) : [];
    return { rows: lines.map(top), head: top(el.querySelector(".mw-lhead, .od-colhead")), footer: top(el.querySelector(".mw-footer")) };
  });

const shiftBetween = (before: Layout, after: Layout): number =>
  before.rows.length !== after.rows.length ? Number.POSITIVE_INFINITY : Math.max(0, ...before.rows.map((top, i) => Math.abs(top - after.rows[i]!)), Math.abs(before.head - after.head), Math.abs(before.footer - after.footer));

const LAYOUT_FILLS_AT_0906 = [
  hynix("0000101", "buy", 5, 190_000, "090657"),
  hynix("0000102", "buy", 5, 190_200, "090658"),
  hynix("0000103", "sell", 4, 190_300, "090658"),
  hynix("0000104", "sell", 6, 190_400, "090659"),
];

for (const width of [1600, 1280]) {
  test(`${width}px 폭에서 체결 표시를 켜고 꺼도 호가 줄이 1px 넘게 움직이지 않고 표시가 잔량 숫자와 체결 목록 가격을 가리지 않는다`, async ({ page, scenario }) => {
    const held = holdExecutionDay(scenario, DATE);
    await openFills(page, scenario, { plan: rowPlan(width), history: { [TODAY]: BOUGHT_TODAY, [DATE]: LAYOUT_FILLS_AT_0906 } });
    await openExplore(page, CHART);
    await pointMinute(page, 9, 6);
    await held.received;
    const roots = { book: bookOf(page, "book-b"), order: orderOf(page, "order-b") };
    for (const root of Object.values(roots)) await expect(root.locator(".mw-lr")).toHaveCount(20);
    const without = { book: await layoutOf(roots.book), order: await layoutOf(roots.order) };
    for (const root of Object.values(roots)) expect(await shownIn(root)).toEqual([]);

    held.release();
    for (const root of Object.values(roots)) await expect.poll(() => shownIn(root)).toHaveLength(4);
    for (const name of ["book", "order"] as const) {
      const shift = shiftBetween(without[name], await layoutOf(roots[name]));
      const judged = await roots[name].evaluate(judgeFillMarks);
      console.log(`${width}px ${name}: 표시 ${judged.marks}개, 표시 유무 최대 줄 이동 ${shift}px, 잔량·가격·체결 목록 글자 ${judged.obstacles}개와 겹침 ${judged.overlaps.length}건`);
      expect(shift).toBeLessThanOrEqual(1);
      expect(judged.obstacles).toBeGreaterThan(0);
      expect(judged).toMatchObject({ marks: 4, hidden: [], partial: [], overlaps: [] });
    }
    await expect(roots.order.getByTestId("ladder-fill").first()).toContainText("매");
    await saveShot(page, `replay-my-fills-8-${width}`);
  });
}

const FILLED_EVERY_ROW = Array.from({ length: 20 }, (_, row) => 189_400 + row * 100).flatMap((price, row) => [
  hynix(String(1001 + row * 2).padStart(7, "0"), "buy", 120, price, "090659"),
  hynix(String(1002 + row * 2).padStart(7, "0"), "sell", 120, price, "090659"),
]);

const narrowPlanForStage = (width: number) => {
  const base = narrowPlan(width);
  return { ...base, rects: { ...base.rects!, "book-b": { ...base.rects!["book-b"]!, w: width / canvasWidthAt(base.viewport!.width) } } };
};

for (const { width, quantityHidden } of [{ width: 302, quantityHidden: 4 }, { width: 240, quantityHidden: 0 }]) {
  test(`${width}px 10호가창에서도 체결 표시가 숨지 않고 다른 숫자와 겹치지 않으며 정보 카드와 겹치는 줄만 수량을 줄인다`, async ({ page, scenario }) => {
    await openFills(page, scenario, { plan: narrowPlanForStage(width), history: { [TODAY]: BOUGHT_TODAY, [DATE]: FILLED_EVERY_ROW } });
    await openExplore(page, CHART);
    await pointMinute(page, 9, 6);
    const book = bookOf(page, "book-b");
    await expect(book.getByTestId("ladder-fill")).toHaveCount(40);
    expect(Math.round((await book.boundingBox())!.width)).toBe(width);
    const judged = await book.evaluate(judgeFillMarks);
    console.log(`${width}px 10호가창: ${JSON.stringify(judged)}`);
    expect(judged).toMatchObject({ marks: 40, solo: quantityHidden, hidden: [], partial: [], overlaps: [], clippedValues: [] });
    await saveShot(page, `replay-my-fills-9-${width}`);
  });
}

test("기본 폭 10호가창의 체결 목록은 매도 표시가 있는 줄만 자리를 내주고 나머지 줄의 가격을 그대로 보인다", async ({ page, scenario }) => {
  const held = holdExecutionDay(scenario, DATE);
  await openFills(page, scenario, { plan: narrowPlanForStage(320), history: { [TODAY]: BOUGHT_TODAY, [DATE]: [hynix("0000501", "sell", 123_456, 190_000, "090659")] } });
  await openExplore(page, CHART);
  await pointMinute(page, 9, 6);
  await held.received;
  const book = bookOf(page, "book-b");
  await expect(book.locator(".mw-lr")).toHaveCount(20);
  const before = (await book.evaluate(judgeFillMarks)).tradePrices;
  expect(before).toBe(10);
  held.release();
  await expect(book.getByTestId("ladder-fill")).toHaveCount(1);
  await saveShot(page, "replay-my-fills-10-one-sell-320");
  expect(await book.evaluate(judgeFillMarks)).toMatchObject({ solo: 0, tradePrices: before - 1, hidden: [], partial: [], overlaps: [], clippedValues: [] });
});

test("체결 점 위에서 눌러 끌면 그 점이 아니라 끈 자리의 시각으로 간다", async ({ page, scenario }) => {
  await openFills(page, scenario, { plan: WIDE_CHART });
  await openExplore(page, CHART);
  await pointMinute(page, 9, 3);
  const dot = frame(page, CHART).locator(`[data-testid="replay-fill-dot"][data-second="${secOfDay(9, 4, 10)}"]`);
  const from = (await dot.boundingBox())!;
  const track = (await frame(page, CHART).getByTestId("tick-replay-scrubber").boundingBox())!;
  const y = from.y + from.height / 2;
  await page.mouse.move(from.x + from.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(track.x + 1, y, { steps: 4 });
  await page.mouse.up();
  await expect(clockOf(page, CHART)).toHaveAttribute("data-second", String(secOfDay(9, 0, 59)));
});

const boxOf = (target: Locator) => target.evaluate((el) => {
  const rect = el.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
});
type Box = Awaited<ReturnType<typeof boxOf>>;
const overlaps = (a: Box, b: Box): boolean => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

const THEME_FILLS_AT_0904 = [
  hynix("0000101", "buy", 5, 190_000, "090457"),
  hynix("0000102", "buy", 5, 190_200, "090458"),
  hynix("0000103", "sell", 4, 190_300, "090459"),
  hynix("0000104", "sell", 6, 190_400, "090610"),
];

for (const theme of ["dark", "light"] as const) {
  test(`그룹 호가 복기(${theme})에서 주문 잠금 줄, 내 체결 표시, 당시 평단가, 누적 체결 요약이 모두 보이고 서로 겹치지 않는다`, async ({ page, scenario }) => {
    await page.addInitScript((key) => localStorage.setItem("vally.theme", key), theme === "dark" ? "editorial-dark" : "editorial-light");
    await openFills(page, scenario, { plan: HOLDING_PLAN, history: { [TODAY]: BOUGHT_TODAY, [DATE]: THEME_FILLS_AT_0904 } });
    await openExplore(page, CHART);
    await pointMinute(page, 9, 4);
    const order = orderOf(page, "order-b");
    await expectThen(order, 6, 190_100);
    await expect.poll(() => markRowsOf(order)).toEqual([{ price: "190100", title: "당시 평단가" }]);
    await expect(order.getByTestId("summary-then-fills-buy")).toHaveText("매수 10주 · 2건");
    await expect(order.getByTestId("summary-then-fills-sell")).toHaveText("매도 4주 · 1건");

    const lock = order.getByTestId("order-replay-lock");
    await expect(lock).toBeVisible();
    await expect(lock).toContainText("복기 중 · 주문 잠금");
    const [windowBox, lockBox, summaryBox, thenBox] = await Promise.all([
      boxOf(order),
      boxOf(lock),
      boxOf(order.getByTestId("order-summary")),
      boxOf(order.getByTestId("summary-then-badge")),
    ]);
    expect(lockBox.left).toBeGreaterThanOrEqual(windowBox.left);
    expect(lockBox.right).toBeLessThanOrEqual(windowBox.right + 0.5);
    expect(lockBox.top).toBeGreaterThanOrEqual(summaryBox.bottom - 0.5);
    expect(overlaps(thenBox, lockBox)).toBe(false);

    const quantityBox = await boxOf(order.getByTestId("summary-quantity"));
    const averageBox = await boxOf(order.getByTestId("summary-average"));
    const fillsSummaryBox = await boxOf(order.getByTestId("summary-then-fills"));
    expect(overlaps(thenBox, quantityBox)).toBe(false);
    expect(overlaps(quantityBox, averageBox)).toBe(false);
    expect(overlaps(averageBox, fillsSummaryBox)).toBe(false);
    expect(fillsSummaryBox.right).toBeLessThanOrEqual(summaryBox.right + 0.5);

    const fills = await order.getByTestId("ladder-fill").all();
    expect(fills.length).toBeGreaterThan(0);
    const ladderTop = (await boxOf(order.locator(".mw-lr").first())).top;
    const boxes: Box[] = [];
    for (const fill of fills) {
      const box = await boxOf(fill);
      expect(box.top).toBeGreaterThanOrEqual(lockBox.bottom - 0.5);
      expect(box.top).toBeGreaterThanOrEqual(ladderTop - 0.5);
      expect(overlaps(box, lockBox)).toBe(false);
      boxes.push(box);
    }
    for (const [index, box] of boxes.entries()) for (const other of boxes.slice(index + 1)) expect(overlaps(box, other)).toBe(false);
    const average = await boxOf(order.getByTestId("ladder-mark"));
    for (const box of boxes) expect(overlaps(box, average)).toBe(false);
    expect(await order.evaluate(judgeFillMarks)).toMatchObject({ hidden: [], partial: [], overlaps: [] });
    await saveShot(order, `replay-group-book-lock-fills-${theme}`);
  });
}
