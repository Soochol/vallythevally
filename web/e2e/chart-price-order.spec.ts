import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { installChartProbe } from "./chart-probe";
import { cell, expect, fixedWait, pollSaved, type Scenario } from "./harness";
import { BASE, CODE, confirmOrdersOn, openOrder, openOrderWindow, ordersOn, pinQuote, test, tradingApi, writesTo } from "./order-window";

const DAY = 86_400;
const BARS = 60;

test.beforeEach(async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  const last = Math.floor((scenario.now / 1000 + 9 * 3600) / DAY) * DAY - 9 * 3600;
  const bars = Array.from({ length: BARS }, (_, i): Bar => ({ t: last - (BARS - 1 - i) * DAY, o: BASE - 500, h: BASE + 1_000, l: BASE - 1_000, c: BASE, v: 1_000 }));
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    return { body: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars, current: null, nextBefore: null, seq: null } };
  });
});

const isKrxDaySummary = (url: string) => {
  const { pathname, searchParams } = new URL(url);
  return pathname === `/api/symbols/${CODE}/day-summary` && searchParams.get("venue") === "krx";
};

const krxReads = (scenario: Scenario) => scenario.requests.filter((request) => isKrxDaySummary(request.url())).length;

const openChartOnly = (page: Page, scenario: Parameters<typeof openOrderWindow>[1]) =>
  openOrderWindow(page, scenario, false, undefined, undefined, undefined, undefined, (windows) => windows.filter((window) => window.kind !== "order"), false);

async function pointAt(page: Page, price: number) {
  return page.evaluate((price) => {
    const probe = window.chartProbes.at(-1)!;
    const y = probe.chart.panes()[0]!.getSeries()[0]!.priceToCoordinate(price);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (y === null) throw new Error("가격이 화면 밖입니다");
    return { x: box.x + box.width * 0.4, y: box.y + y };
  }, price);
}

async function openPopover(page: Page, price: number) {
  const point = await pointAt(page, price);
  await page.mouse.move(point.x - 5, point.y);
  await page.mouse.move(point.x, point.y);
  await expect(cell(page).getByTestId("chart-price-plus")).toHaveAttribute("data-price", String(price));
  await cell(page).getByTestId("chart-price-plus").click();
  await expect(dialog(page)).toBeVisible();
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "이 가격 주문", exact: true });
const preview = (page: Page) => cell(page).getByTestId("chart-order-preview");
const orderLines = (page: Page) => cell(page).getByTestId("chart-order-line");
const lineAt = (page: Page, side: "buy" | "sell", price: number) => cell(page).locator(`[data-testid="chart-order-line"][data-side="${side}"][data-price="${price}"]`);

async function grab(page: Page, line: Locator) {
  await expect(line).toBeVisible();
  const box = (await line.boundingBox())!;
  const at = { x: box.x + box.width * 0.4, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  return at;
}

async function dragTo(page: Page, price: number) {
  const point = await pointAt(page, price);
  await page.mouse.move(point.x, point.y, { steps: 4 });
}

test("+ 팝오버는 주문 창 없이 도달 가격 매수를 낸다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openChartOnly(page, scenario);
  await openPopover(page, BASE + 500);

  await expect(dialog(page).getByTestId("chart-order-price")).toHaveText("70,500");
  await expect(dialog(page)).toContainText("현재가 대비 +0.71%");
  await expect(dialog(page)).toContainText("보유");
  await expect(dialog(page).getByRole("textbox", { name: "수량" })).toHaveValue("10");
  await expect(dialog(page).getByRole("button", { name: /^오르면 매도/ })).toContainText("10주 · 705,000원");
  await expect(dialog(page).getByTestId("chart-order-slack")).toContainText("70,900원까지");
  await expect(dialog(page).getByRole("button", { name: "알림만 걸기" })).toBeEnabled();
  await expect(dialog(page).getByRole("button", { name: "이 가격에 수평선" })).toBeEnabled();

  const buy = dialog(page).getByRole("button", { name: /^오르면 매수/ });
  await expect(buy).toContainText("10주 · 709,000원까지");
  await buy.click();

  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10000", body: { dmst_stex_tp: "KRX", stk_cd: CODE, trde_tp: "28", cond_uv: "70500", ord_uv: "70900", ord_qty: "10" } });
  await expect(dialog(page)).toHaveCount(0);
  await expect(cell(page).getByTestId("order-status")).toContainText("접수");
});

test("팝오버를 연 채 점선을 끌면 값이 함께 바뀌고 Esc 는 끌기 전 가격으로 돌린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openChartOnly(page, scenario);
  await openPopover(page, BASE + 500);
  await expect(dialog(page).getByRole("button", { name: /^오르면 매수/ })).toBeEnabled();
  const before = (await dialog(page).boundingBox())!;

  await grab(page, preview(page));
  await dragTo(page, BASE - 400);
  await expect(dialog(page).getByTestId("chart-order-price")).toHaveText("69,600");
  await expect(dialog(page)).toContainText("현재가 대비 −0.57%");
  await expect(dialog(page).getByRole("button", { name: /^내리면 매수/ })).toContainText("10주 · 696,000원");
  expect(await dialog(page).boundingBox()).toEqual(before);

  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(dialog(page).getByTestId("chart-order-price")).toHaveText("70,500");
  await expect(preview(page)).toHaveAttribute("data-price", String(BASE + 500));

  await grab(page, preview(page));
  await dragTo(page, BASE + 800);
  await page.mouse.up();
  await expect(dialog(page).getByTestId("chart-order-price")).toHaveText("70,800");
  const lineBox = (await preview(page).boundingBox())!;
  const plusBox = (await cell(page).getByTestId("chart-price-plus").boundingBox())!;
  expect(Math.abs(plusBox.y + plusBox.height / 2 - (lineBox.y + lineBox.height / 2))).toBeLessThanOrEqual(1);
  expect(api.kiwoomOrders).toHaveLength(0);
});

test("미체결과 발동 전 스톱은 점선과 이름표로 보이고 겹치지 않으며 × 로 취소한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const waiting = { ...openOrder("0000002", "buy", BASE + 700, 10), stopPrice: BASE + 500 };
  const api = tradingApi(scenario, [openOrder("0000001", "sell", BASE + 500, 3), waiting, openOrder("0000003", "buy", BASE - 300, 10)]);
  await openChartOnly(page, scenario);

  await expect(orderLines(page)).toHaveCount(3);
  await expect(lineAt(page, "buy", BASE + 500)).toContainText("오르면 매수 10주");
  await expect(lineAt(page, "sell", BASE + 500)).toContainText("오르면 매도 3주");
  await expect(lineAt(page, "buy", BASE - 300)).toContainText("내리면 매수 10주");

  const sell = (await lineAt(page, "sell", BASE + 500).locator(".cpo-label").boundingBox())!;
  const buy = (await lineAt(page, "buy", BASE + 500).locator(".cpo-label").boundingBox())!;
  expect(buy.x + buy.width).toBeLessThanOrEqual(sell.x);
  const plot = await page.evaluate(() => {
    const { chart } = window.chartProbes.at(-1)!;
    return chart.chartElement().getBoundingClientRect().right - chart.priceScale("right").width();
  });
  expect(sell.x + sell.width).toBeLessThanOrEqual(plot);

  await lineAt(page, "buy", BASE - 300).getByRole("button", { name: "내리면 매수 10주 취소" }).click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10003", body: { orig_ord_no: "0000003" } });
});

test("미체결 선을 끌면 놓을 때 한 번만 정정하고 Esc 는 요청 없이 되돌린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000003", "buy", BASE - 300, 10)]);
  await openChartOnly(page, scenario);

  await grab(page, lineAt(page, "buy", BASE - 300));
  await dragTo(page, BASE - 600);
  await expect(orderLines(page)).toContainText("69,700 → 69,400");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(lineAt(page, "buy", BASE - 300)).toBeVisible();

  await grab(page, lineAt(page, "buy", BASE - 300));
  await dragTo(page, BASE + 600);
  await expect(orderLines(page)).toContainText("69,700 → 69,900");
  await dragTo(page, BASE - 600);
  expect(api.kiwoomOrders).toHaveLength(0);
  await page.mouse.up();

  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10002", body: { orig_ord_no: "0000003", mdfy_uv: "69400" } });
  expect(api.kiwoomOrders[0]!.body.mdfy_cond_uv).toBeUndefined();
});

test("발동 전 스톱을 끌면 스톱가와 지정가를 함께 정정하고 현재가를 넘지 못한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [{ ...openOrder("0000002", "buy", BASE + 900, 10), stopPrice: BASE + 500 }]);
  await openChartOnly(page, scenario);

  const krx = page.waitForResponse((response) => isKrxDaySummary(response.url()));
  await grab(page, lineAt(page, "buy", BASE + 500));
  await krx;
  await dragTo(page, BASE - 600);
  await page.mouse.up();

  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10002", body: { orig_ord_no: "0000002", mdfy_cond_uv: "70100", mdfy_uv: "70500" } });
});

async function trade(scenario: Scenario, price: number) {
  const subs = () => scenario.live.messages.flatMap((message) => (message.type === "subscribe_feed" && message.kind === "trades" && message.symbol === CODE ? [message.sub] : []));
  await pollSaved(() => subs().length).toBeGreaterThan(0);
  for (const sub of subs()) scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: scenario.now / 1000 + 61, price, qty: 1, venue: "krx", strength: 100 }] });
}

test("끄는 동안 발동한 스톱은 놓아도 정정하지 않고 알린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [{ ...openOrder("0000002", "sell", BASE - 900, 10), stopPrice: BASE - 500 }]);
  await openChartOnly(page, scenario);

  await grab(page, lineAt(page, "sell", BASE - 500));
  await dragTo(page, BASE - 200);
  await expect(orderLines(page)).toContainText("69,500 → 69,800");
  await trade(scenario, BASE - 600);
  api.open[0] = { ...openOrder("0000002", "sell", BASE - 900, 10), openQuantity: 6 };
  await expect(orderLines(page)).toContainText("오르면 매도 6주", { timeout: 20_000 });
  await page.mouse.up();

  await expect(cell(page).getByTestId("order-status")).toContainText("주문이 바뀌어 정정하지 않았습니다");
  expect(api.kiwoomOrders).toHaveLength(0);
});

test("주문 확인이 켜져 있으면 + 팝오버 주문과 끌어서 정정이 확인 창을 거친다", async ({ page, scenario }) => {
  ordersOn(scenario);
  confirmOrdersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000003", "buy", BASE - 300, 10)]);
  await openChartOnly(page, scenario);
  const confirm = page.getByTestId("order-confirm");

  await openPopover(page, BASE + 500);
  await dialog(page).getByRole("button", { name: /^오르면 매수/ }).click();
  await expect(confirm).toContainText("10주 · 오르면 70,500원 → 지정가 70,900원");
  expect(writesTo(api, "place")).toHaveLength(0);
  await page.getByRole("button", { name: "취소", exact: true }).click();

  await grab(page, lineAt(page, "buy", BASE - 300));
  await dragTo(page, BASE - 600);
  await page.mouse.up();
  await expect(confirm).toContainText("69,400");
  expect(api.kiwoomOrders).toHaveLength(0);
  await page.getByRole("button", { name: "매수 정정 보내기" }).click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
});

test("건 도달 가격 주문은 새로 고쳐도 도달 가격 자리에 남는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openChartOnly(page, scenario);
  await openPopover(page, BASE + 500);
  await dialog(page).getByRole("button", { name: /^오르면 매수/ }).click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  api.open.push({ ...openOrder("0000099", "buy", BASE + 900, 10), stopPrice: BASE + 500 });

  await page.reload();

  await expect(lineAt(page, "buy", BASE + 500)).toContainText("오르면 매수 10주");
  await expect(orderLines(page)).toHaveCount(1);
});

test("KRX 직전가가 이미 닿은 가격은 오르면 매수를 끈다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openChartOnly(page, scenario);
  pinQuote(scenario, CODE, BASE, 0, { combined: BASE - 100, krx: BASE + 200 });
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openPopover(page, BASE + 100);

  await expect(dialog(page)).toContainText("현재가 대비 +0.29%");
  const buy = dialog(page).getByRole("button", { name: /^오르면 매수/ });
  await expect(buy).toContainText("KRX 기준 이미 도달");
  await expect(buy).toBeDisabled();
  expect(api.kiwoomOrders).toHaveLength(0);
});

test("KRX 시세는 팝오버를 연 동안에만 읽는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario, [{ ...openOrder("0000002", "buy", BASE + 900, 10), stopPrice: BASE + 500 }]);
  await openChartOnly(page, scenario);
  await expect(lineAt(page, "buy", BASE + 500)).toBeVisible();
  await fixedWait(page, 6_000, "요약 다시 받기 주기 5초 동안 KRX 요청이 없음을 본다");
  expect(krxReads(scenario)).toBe(0);

  await openPopover(page, BASE + 800);
  await pollSaved(() => krxReads(scenario), { timeout: 15_000 }).toBeGreaterThan(1);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  const closed = krxReads(scenario);
  await fixedWait(page, 6_000, "팝오버를 닫은 뒤 다시 받기 주기 동안 KRX 요청이 없음을 본다");
  expect(krxReads(scenario)).toBe(closed);
});

test("확인 창을 10초 넘게 열어 두어도 KRX 를 다시 읽어 스톱 주문이 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  confirmOrdersOn(scenario);
  const api = tradingApi(scenario);
  await openChartOnly(page, scenario);
  await openPopover(page, BASE + 500);
  await dialog(page).getByRole("button", { name: /^오르면 매수/ }).click();
  await expect(page.getByTestId("order-confirm")).toBeVisible();
  await fixedWait(page, 11_000, "KRX 값이 낡았다고 보는 10초를 넘긴다");

  await page.getByRole("button", { name: "매수 주문 보내기" }).click();

  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10000", body: { trde_tp: "28", cond_uv: "70500" } });
});
