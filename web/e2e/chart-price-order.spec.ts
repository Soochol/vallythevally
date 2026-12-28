import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { installChartProbe } from "./chart-probe";
import { cell, expect, expectMenuOpened, fixedWait, pollSaved, type Scenario } from "./harness";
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
  await expectMenuOpened(dialog(page));
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "이 가격 주문", exact: true });
const preview = (page: Page) => cell(page).getByTestId("chart-order-preview");
const orderLines = (page: Page) => cell(page).getByTestId("chart-order-line");
const tagNamed = (page: Page, name: string) => cell(page).getByTestId("chart-order-tag").and(page.getByRole("button", { name, exact: true }));
const rowAt = (page: Page, price: number) => cell(page).locator(`[data-testid="chart-order-row"][data-price="${price}"]`);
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

const plotRight = (page: Page) =>
  page.evaluate(() => {
    const { chart } = window.chartProbes.at(-1)!;
    return chart.chartElement().getBoundingClientRect().right - chart.priceScale("right").width();
  });

test("미체결과 발동 전 스톱은 y축에 서로 겹치지 않게 보이고 마우스를 올리면 나오는 × 로 취소한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const waiting = { ...openOrder("0000002", "buy", BASE + 700, 10), stopPrice: BASE + 500 };
  const api = tradingApi(scenario, [openOrder("0000001", "sell", BASE + 500, 3), waiting, openOrder("0000003", "buy", BASE - 300, 10)]);
  await openChartOnly(page, scenario);

  await expect(orderLines(page)).toHaveCount(3);
  await expect(tagNamed(page, "69,700원 내리면 매수 10주")).toBeVisible();
  const sell = (await tagNamed(page, "70,500원 오르면 매도 3주").boundingBox())!;
  const buy = (await tagNamed(page, "70,500원 오르면 매수 10주").boundingBox())!;
  expect(Math.abs(sell.y - buy.y)).toBeGreaterThanOrEqual(sell.height);
  const plot = await plotRight(page);
  for (const box of [sell, buy]) expect(box.x).toBeGreaterThanOrEqual(plot - 1);

  await tagNamed(page, "69,700원 내리면 매수 10주").hover();
  await rowAt(page, BASE - 300).getByRole("button", { name: "내리면 매수 10주 취소" }).click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10003", body: { orig_ord_no: "0000003" } });
});

test("같은 가격의 같은 매매 주문은 한 줄로 묶이고 끌면 묶음 전체를 정정한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const numbers = ["0000001", "0000002", "0000003"];
  const api = tradingApi(scenario, numbers.map((orderNo) => openOrder(orderNo, "sell", BASE + 500, 41)));
  await openChartOnly(page, scenario);
  await expect(orderLines(page)).toHaveCount(1);
  await expect(tagNamed(page, "70,500원 오르면 매도 123주 · 3건")).toBeVisible();

  await grab(page, lineAt(page, "sell", BASE + 500));
  await dragTo(page, BASE + 700);
  await page.mouse.up();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(3);
  expect(api.kiwoomOrders.map(({ apiId, body }) => [apiId, body.orig_ord_no, body.mdfy_uv]).sort()).toEqual(numbers.map((orderNo) => ["kt10002", orderNo, "70700"]));
});

const NEAR_ORDERS = [openOrder("0000001", "sell", BASE + 500, 41), openOrder("0000002", "sell", BASE + 500, 41), openOrder("0000003", "sell", BASE + 600, 5)];

test("비슷한 가격의 주문은 글자를 벌려 모두 보이고 × 는 그 가격만 모두 취소한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, NEAR_ORDERS);
  await openChartOnly(page, scenario);
  await page.setViewportSize({ width: 1440, height: 520 });
  await expect(cell(page).getByTestId("chart-order-tag")).toHaveText(["70,600", "70,500"]);
  const [upper, lower] = await Promise.all([tagNamed(page, "70,600원 오르면 매도 5주"), tagNamed(page, "70,500원 오르면 매도 82주 · 2건")].map(async (tag) => (await tag.boundingBox())!));
  expect(lower!.y - upper!.y).toBeGreaterThanOrEqual(upper!.height);
  await expect(cell(page).getByTestId("chart-order-row")).toHaveCount(0);

  await tagNamed(page, "70,500원 오르면 매도 82주 · 2건").hover();
  await expect(cell(page).getByTestId("chart-order-row")).toHaveText("오르면 매도 82주 · 2건");
  await rowAt(page, BASE + 500).getByRole("button").click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(2);
  expect(api.kiwoomOrders.map(({ apiId, body }) => [apiId, body.orig_ord_no]).sort()).toEqual([["kt10003", "0000001"], ["kt10003", "0000002"]]);

  await page.mouse.move(2, 2);
  await expect(cell(page).getByTestId("chart-order-row")).toHaveCount(0);
  await expect(cell(page).getByTestId("chart-order-tag")).toHaveText("70,600");
});

test("가격 글자를 끌면 그 가격의 주문만 정정하고 Esc 는 요청 없이 되돌린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, NEAR_ORDERS);
  await openChartOnly(page, scenario);
  await page.setViewportSize({ width: 1440, height: 520 });
  const tag = tagNamed(page, "70,600원 오르면 매도 5주");
  await expect(tag).toBeVisible();
  const from = await pointAt(page, BASE + 600);
  const to = await pointAt(page, BASE + 900);

  for (const release of ["Escape", "drop"] as const) {
    const grabbed = await grab(page, tag);
    await page.mouse.move(grabbed.x, grabbed.y + to.y - from.y, { steps: 4 });
    await expect(tag).toHaveText("70,900");
    if (release === "Escape") await page.keyboard.press("Escape");
    await page.mouse.up();
    if (release === "Escape") expect(api.kiwoomOrders).toHaveLength(0);
    await page.mouse.move(2, 2);
  }
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10002", body: { orig_ord_no: "0000003", mdfy_uv: "70900" } });
});

test("현재가 옆 주문은 뱃지를 비켜 가고, 자리가 모자라면 건수로 합쳐 줄로 펼친다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [
    openOrder("0000001", "buy", BASE - 100, 10),
    ...Array.from({ length: 7 }, (_, i) => openOrder(`000001${i}`, "sell", BASE + 100 + i * 100, i + 1)),
  ]);
  await openChartOnly(page, scenario);
  await page.setViewportSize({ width: 1440, height: 520 });
  const last = await pointAt(page, BASE);
  const joinedTag = tagNamed(page, "매도 주문 7건");
  const sell = (await joinedTag.boundingBox())!;
  const buy = (await tagNamed(page, "69,900원 내리면 매수 10주").boundingBox())!;
  expect(sell.y + sell.height).toBeLessThanOrEqual(last.y - 9);
  expect(buy.y).toBeGreaterThanOrEqual(last.y + 9);

  await joinedTag.hover();
  await expect(cell(page).getByTestId("chart-order-row")).toHaveCount(7);
  await rowAt(page, BASE + 300).getByRole("button").click();
  await pollSaved(() => api.kiwoomOrders).toHaveLength(1);
  expect(api.kiwoomOrders[0]).toMatchObject({ apiId: "kt10003", body: { orig_ord_no: "0000012" } });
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

  await expect(lineAt(page, "buy", BASE + 500)).toBeVisible();
  await expect(tagNamed(page, "70,500원 오르면 매수 10주")).toBeVisible();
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
