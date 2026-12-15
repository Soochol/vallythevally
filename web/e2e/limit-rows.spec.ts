import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { DEFAULT_ORDER_SETTINGS } from "../src/layout/windows/orderSettings";
import { activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, type Scenario } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, SETTINGS, cellAt, center, chipAt, dragChip, openOrder, openOrderWindow, ordersOn, pinQuote, snapshot, test, tradingApi, win, writesTo } from "./order-window";

const UPPER = 91_000;
const LOWER = 49_000;
const NOT_RECEIVED = { upper: null, lower: null };
const FIGURES = FUNDAMENTAL_FIGURES;

type Kind = "upper" | "lower";
type Box = { readonly top: number; readonly bottom: number; readonly height: number };

const limitRow = (scope: Locator, kind: Kind): Locator => scope.locator(`[data-limit-row="${kind}"]`);
const limitCell = (scope: Locator, kind: Kind, side: "buy" | "sell"): Locator => limitRow(scope, kind).locator(`[data-order-cell][data-side="${side}"]`);
const boxOf = (target: Locator): Promise<Box> => target.evaluate((el) => { const { top, bottom, height } = el.getBoundingClientRect(); return { top, bottom, height }; });
const ladderPrices = (scope: Locator): Promise<(string | null)[]> => scope.locator(".mw-lr, .mw-limit").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-price")));

async function setOrderHeight(page: Page, height: string): Promise<void> {
  await win(page).evaluate((order, value) => {
    const host = order.closest<HTMLElement>(".dock-window-host")!;
    host.style.flex = value === "" ? "" : "none";
    host.style.height = value;
  }, height);
}

function confirmOrders(scenario: Scenario, confirm: boolean): void {
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { ...DEFAULT_ORDER_SETTINGS, confirmOrders: confirm } });
}

const confirmButton = (page: Page): Locator => page.getByRole("dialog").filter({ has: page.getByTestId("order-confirm") }).getByRole("button", { name: /보내기$/ });

async function sendOrConfirm(page: Page, confirm: boolean): Promise<void> {
  if (!confirm) {
    await expect(page.getByTestId("order-confirm")).toHaveCount(0);
    return;
  }
  await expect(page.getByTestId("order-confirm")).toBeVisible();
  await confirmButton(page).click();
}

test("호가주문창의 상한가·하한가 줄은 사다리 위아래에 구분선과 간격 없이 이어지고 가격과 이름표를 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const order = win(page);
  const upper = limitRow(order, "upper");
  const lower = limitRow(order, "lower");
  await expect(upper).toContainText("91,000");
  await expect(upper.getByTestId("limit-row-tag")).toHaveText("상한");
  await expect(lower).toContainText("49,000");
  await expect(lower.getByTestId("limit-row-tag")).toHaveText("하한");
  const rows = order.locator(".mw-lr");
  await expect(rows).toHaveCount(20);
  const [top, first, last, bottom, colhead] = await Promise.all([boxOf(upper), boxOf(rows.first()), boxOf(rows.last()), boxOf(lower), boxOf(page.getByTestId("order-colhead"))]);
  expect(top.bottom).toBeCloseTo(first.top, 1);
  expect(last.bottom).toBeCloseTo(bottom.top, 1);
  expect(top.height).toBeCloseTo(first.height, 1);
  expect(bottom.height).toBeCloseTo(first.height, 1);
  expect(top.top - colhead.bottom).toBeLessThanOrEqual(4.5);
  const line = (target: Locator) => target.evaluate((el) => { const style = getComputedStyle(el); return { image: style.backgroundImage, borders: [style.borderTopWidth, style.borderBottomWidth], shadow: style.boxShadow }; });
  expect(await line(rows.nth(1))).toMatchObject({ image: expect.stringContaining("linear-gradient") });
  for (const row of [upper, lower]) expect(await line(row)).toEqual({ image: "none", borders: ["0px", "0px"], shadow: "none" });
  await expect(order.locator(`[data-order-cell][data-price="${UPPER}"]`)).toHaveCount(2);
  await expect(order.locator(`[data-order-cell][data-price="${LOWER}"]`)).toHaveCount(2);
});

test("호가주문창이 작아 스크롤해도 상한가·하한가 줄은 맨 위와 맨 아래에 남고 그 사이 줄만 움직인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await setOrderHeight(page, "380px");
  const ladder = page.getByTestId("order-ladder");
  const order = win(page);
  await expect.poll(() => ladder.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(24);
  const reach = await ladder.evaluate((el) => el.scrollHeight - el.clientHeight);
  const firstRowTops: number[] = [];
  for (const scrollTop of [0, Math.round(reach / 2), reach]) {
    await ladder.evaluate((el, value) => { el.scrollTop = value; }, scrollTop);
    await expect.poll(() => ladder.evaluate((el) => el.scrollTop)).toBe(scrollTop);
    const [colhead, upper, lower, frame, first] = await Promise.all([boxOf(page.getByTestId("order-colhead")), boxOf(limitRow(order, "upper")), boxOf(limitRow(order, "lower")), boxOf(ladder), boxOf(order.locator(".mw-lr").first())]);
    expect(upper.top - colhead.bottom, `스크롤 ${scrollTop}`).toBeGreaterThanOrEqual(-0.5);
    expect(upper.top - colhead.bottom, `스크롤 ${scrollTop}`).toBeLessThanOrEqual(4.5);
    expect(frame.bottom - lower.bottom, `스크롤 ${scrollTop}`).toBeGreaterThanOrEqual(-0.5);
    expect(frame.bottom - lower.bottom, `스크롤 ${scrollTop}`).toBeLessThanOrEqual(12.5);
    await expect(limitRow(order, "upper")).toContainText("91,000");
    await expect(limitRow(order, "lower")).toContainText("49,000");
    firstRowTops.push(first.top);
  }
  expect(firstRowTops[0]! - firstRowTops[2]!).toBeGreaterThan(24);
});

test("호가주문창 스크롤 끝에서 고정 줄에 가려진 일반 칸이 아니라 고정 줄의 칸에 끌어 놓으면 그 가격으로 정정한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5)]);
  await openOrderWindow(page, scenario);
  await setOrderHeight(page, "380px");
  const ladder = page.getByTestId("order-ladder");
  await expect.poll(() => ladder.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(24);
  await ladder.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); });
  const covered = await win(page).locator(".mw-lr").evaluateAll((rows) => {
    const sticky = document.querySelector('[data-limit-row="lower"]')!.getBoundingClientRect();
    return rows.filter((row) => { const box = row.getBoundingClientRect(); return box.bottom > sticky.top + 1 && box.top < sticky.bottom - 1; }).map((row) => row.getAttribute("data-price"));
  });
  expect(covered.length).toBeGreaterThan(0);
  await dragChip(page, chipAt(page, "buy", 70_000), await center(limitCell(win(page), "lower", "buy")));
  await pollSavedModifies(api, LOWER);
});

test("빈 일반 줄이 고정 줄 밑에 가려져 있어도 상한가 줄에 끌어 놓으면 그 가격으로 정정한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5)]);
  const full = snapshot(BASE);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, { ...full, asks: full.asks.slice(0, 3), bids: full.bids.slice(0, 3) });
  await setOrderHeight(page, "380px");
  const ladder = page.getByTestId("order-ladder");
  await expect.poll(() => ladder.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(24);
  await ladder.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); });
  const target = await center(limitCell(win(page), "upper", "buy"));
  const coveredEmpty = await win(page).locator(".mw-lr[data-empty]").evaluateAll((rows, y) => rows.filter((row) => { const box = row.getBoundingClientRect(); return box.top <= y && box.bottom > y; }).length, target.y);
  expect(coveredEmpty).toBe(1);
  await dragChip(page, chipAt(page, "buy", 70_000), target);
  await pollSavedModifies(api, UPPER);
});

async function pollSavedModifies(api: ReturnType<typeof tradingApi>, price: number): Promise<void> {
  await expect.poll(() => writesTo(api, "modify").map((write) => [write.body.orderNo, write.body.price])).toEqual([["0000001", price]]);
}

test("상한가가 사다리 줄 안에 있으면 상한가 줄이 비고 하한가가 사다리 줄 안에 있으면 하한가 줄이 비어 같은 가격이 두 번 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", { upper: 71_000, lower: 69_100 });
  const order = win(page);
  await expect(limitRow(order, "upper")).toHaveAttribute("data-empty", "");
  await expect(limitRow(order, "lower")).toHaveAttribute("data-empty", "");
  const prices = (await ladderPrices(order)).filter((price) => price !== null);
  expect(prices).toHaveLength(20);
  expect(new Set(prices).size).toBe(20);
  await expect(order.locator('[data-order-cell][data-side="buy"][data-price="71000"]')).toHaveCount(1);
  await expect(order.locator('[data-order-cell][data-side="sell"][data-price="69100"]')).toHaveCount(1);
});

test("상한가가 사다리 줄 바로 밖이면 상한가 줄이 그 가격을 보이고 한 틱 안쪽이면 비어 있다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", { upper: 71_100, lower: 69_000 });
  const order = win(page);
  await expect(limitRow(order, "upper")).toContainText("71,100");
  await expect(limitRow(order, "lower")).toContainText("69,000");
  const prices = (await ladderPrices(order)).filter((price) => price !== null);
  expect(prices).toHaveLength(22);
  expect(new Set(prices).size).toBe(22);
});

for (const confirm of [false, true]) {
  const mode = confirm ? "주문 확인을 켜면" : "주문 확인을 끄면";

  test(`${mode} 상한가 줄과 하한가 줄의 주문 칸 더블클릭이 그 줄의 가격으로 신규를 보낸다`, async ({ page, scenario }) => {
    confirmOrders(scenario, confirm);
    ordersOn(scenario);
    const api = tradingApi(scenario);
    await openOrderWindow(page, scenario);
    await limitCell(win(page), "upper", "buy").dblclick();
    await sendOrConfirm(page, confirm);
    await expect.poll(() => writesTo(api, "place")).toHaveLength(1);
    expect(writesTo(api, "place")[0]!.body).toMatchObject({ code: CODE, side: "buy", price: UPPER });
    await limitCell(win(page), "lower", "sell").dblclick();
    await sendOrConfirm(page, confirm);
    await expect.poll(() => writesTo(api, "place")).toHaveLength(2);
    expect(writesTo(api, "place")[1]!.body).toMatchObject({ code: CODE, side: "sell", price: LOWER });
  });

  test(`${mode} 일반 줄의 주문을 상한가 줄로 끌어 정정하면 그 줄의 가격으로 나가고 하한가 줄의 주문은 다른 줄로 끌어 정정된다`, async ({ page, scenario }) => {
    confirmOrders(scenario, confirm);
    ordersOn(scenario);
    const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "sell", LOWER, 3)]);
    await openOrderWindow(page, scenario);
    await dragChip(page, chipAt(page, "buy", 70_000), await center(limitCell(win(page), "upper", "buy")));
    await sendOrConfirm(page, confirm);
    await expect.poll(() => writesTo(api, "modify").map((write) => [write.body.orderNo, write.body.price])).toEqual([["0000001", UPPER]]);
    await dragChip(page, limitCell(win(page), "lower", "sell").getByTestId("order-chip"), await center(cellAt(page, "sell", 70_100)));
    await sendOrConfirm(page, confirm);
    await expect.poll(() => writesTo(api, "modify").map((write) => [write.body.orderNo, write.body.price])).toEqual([["0000001", UPPER], ["0000002", 70_100]]);
  });

  test(`${mode} 하한가 줄의 주문을 창 밖으로 끌어 놓으면 그 가격의 주문을 모두 취소한다`, async ({ page, scenario }) => {
    confirmOrders(scenario, confirm);
    ordersOn(scenario);
    const api = tradingApi(scenario, [openOrder("0000001", "sell", LOWER, 5), openOrder("0000002", "sell", LOWER, 7)]);
    await openOrderWindow(page, scenario);
    const chip = limitCell(win(page), "lower", "sell").getByTestId("order-chip");
    await expect(chip).toHaveText("12");
    await dragChip(page, chip, { x: 5, y: 5 });
    await sendOrConfirm(page, confirm);
    await expect.poll(() => writesTo(api, "cancel").map((write) => write.body.orderNo).sort()).toEqual(["0000001", "0000002"]);
  });

  test(`${mode} 가격 없는 상한가·하한가 줄에서는 더블클릭도 끌어 놓기도 주문을 보내지 않고 확인창도 열지 않는다`, async ({ page, scenario }) => {
    confirmOrders(scenario, confirm);
    ordersOn(scenario);
    const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "sell", 70_100, 3)]);
    await openOrderWindow(page, scenario, false, "krx", NOT_RECEIVED);
    const order = win(page);
    for (const kind of ["upper", "lower"] as const) {
      const [sell, buy] = [limitRow(order, kind).locator(".od-cell").first(), limitRow(order, kind).locator(".od-cell").last()];
      await sell.dblclick({ force: true });
      await buy.dblclick({ force: true });
      await dragChip(page, chipAt(page, "buy", 70_000), await center(buy));
      await dragChip(page, chipAt(page, "sell", 70_100), await center(sell));
      await expect(page.getByTestId("order-confirm")).toHaveCount(0);
    }
    await dragChip(page, chipAt(page, "buy", 70_000), await center(cellAt(page, "buy", 69_800)));
    await sendOrConfirm(page, confirm);
    await pollSavedModifies(api, 69_800);
    expect(writesTo(api, "place")).toHaveLength(0);
    expect(writesTo(api, "cancel")).toHaveLength(0);
  });
}

test("상한가·하한가를 받지 못하면 두 줄은 비어 있고 그 자리를 더블클릭해도 주문이 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", NOT_RECEIVED);
  const order = win(page);
  for (const kind of ["upper", "lower"] as const) {
    await expect(limitRow(order, kind)).toHaveAttribute("data-empty", "");
    await expect(limitRow(order, kind).getByTestId("limit-row-tag")).toHaveCount(0);
    await expect(limitRow(order, kind).locator("[data-order-cell]")).toHaveCount(0);
    for (const slot of [0, 1]) await limitRow(order, kind).locator(".od-cell").nth(slot).dblclick({ force: true });
  }
  await cellAt(page, "buy", 70_000).dblclick();
  await expect.poll(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ side: "buy", price: 70_000 });
});

test("전체호가를 켜면 상한가·하한가 줄은 사라지고 끄면 사다리 위아래로 돌아온다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const order = win(page);
  await expect(order.locator("[data-limit-row]")).toHaveCount(2);
  await page.getByTestId("order-explorer").click();
  await expect(order.getByTestId("order-explorer-rows")).toBeVisible();
  await expect(order.locator("[data-limit-row]")).toHaveCount(0);
  await page.getByTestId("order-explorer").click();
  await expect(order.locator("[data-limit-row]")).toHaveCount(2);
  await expect(order.locator(".mw-lr")).toHaveCount(20);
});

test.describe("밤새 열어 둔 호가주문창", () => {
  test.use({ clockStart: "20261215235930" });

  test("날짜가 바뀐 뒤 서버가 전날 값을 줘도 08:00에 다시 받은 값이 오기 전에는 두 줄을 비우고 주문하지 않는다", async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    await page.clock.install({ time: scenario.now });
    await openOrderWindow(page, scenario);
    const order = win(page);
    const fundamentals = () => scenario.requests.filter((request) => new URL(request.url()).pathname === `/api/symbols/${CODE}/fundamentals`).length;
    const isFundamentals = (url: URL) => url.pathname === `/api/symbols/${CODE}/fundamentals`;
    const yesterday = { symbol: CODE, upperLimit: UPPER, lowerLimit: LOWER, ...FIGURES };
    await expect(limitRow(order, "upper")).toContainText("91,000");
    const opened = fundamentals();

    const afterMidnight = scenario.hold(isFundamentals);
    await page.clock.runFor(60_000);
    await afterMidnight.received;
    expect(fundamentals()).toBe(opened + 1);
    afterMidnight.reply({ body: yesterday });
    for (const kind of ["upper", "lower"] as const) await expect(limitRow(order, kind)).toHaveAttribute("data-empty", "");
    await expect(order.locator(`[data-order-cell][data-price="${UPPER}"]`)).toHaveCount(0);
    await limitRow(order, "upper").locator(".od-cell").last().dblclick({ force: true });
    await cellAt(page, "buy", 70_000).dblclick();
    await expect.poll(() => writesTo(api, "place")).toHaveLength(1);
    expect(writesTo(api, "place")[0]!.body).toMatchObject({ side: "buy", price: 70_000 });

    const atOpen = scenario.hold(isFundamentals);
    await page.clock.fastForward(28_800_000);
    await atOpen.received;
    expect(fundamentals()).toBe(opened + 2);
    for (const kind of ["upper", "lower"] as const) await expect(limitRow(order, kind)).toHaveAttribute("data-empty", "");
    await expect(order.locator(`[data-order-cell][data-price="${UPPER}"]`)).toHaveCount(0);
    await limitRow(order, "upper").locator(".od-cell").last().dblclick({ force: true });
    await cellAt(page, "sell", 70_100).dblclick();
    await expect.poll(() => writesTo(api, "place")).toHaveLength(2);
    expect(writesTo(api, "place")[1]!.body).toMatchObject({ side: "sell", price: 70_100 });

    atOpen.reply({ body: { symbol: CODE, upperLimit: 95_000, lowerLimit: 50_000, ...FIGURES } });
    await expect(limitRow(order, "upper")).toContainText("95,000");
    await expect(limitRow(order, "lower")).toContainText("50,000");
    await limitCell(order, "upper", "buy").dblclick();
    await expect.poll(() => writesTo(api, "place")).toHaveLength(3);
    expect(writesTo(api, "place")[2]!.body).toMatchObject({ side: "buy", price: 95_000 });
  });
  test("08:00에 받은 값이 아직 전날 값이면 08:30에 다시 받고 새 값이 올 때까지 두 줄을 비운다", async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    await page.clock.install({ time: scenario.now });
    await openOrderWindow(page, scenario);
    const order = win(page);
    await page.clock.runFor(60_000);
    await page.clock.fastForward(28_800_000);
    await expect(limitRow(order, "upper")).toContainText("91,000");

    const refreshed = scenario.hold((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`);
    await page.clock.fastForward(1_800_000);
    await refreshed.received;
    for (const kind of ["upper", "lower"] as const) await expect(limitRow(order, kind)).toHaveAttribute("data-empty", "");
    refreshed.reply({ body: { symbol: CODE, upperLimit: 95_000, lowerLimit: 50_000, ...FIGURES } });
    await expect(limitRow(order, "upper")).toContainText("95,000");
    await expect(limitRow(order, "lower")).toContainText("50,000");
  });
});

const bookSnapshot = (): OrderBook => ({ ...snapshot(BASE), symbol: CODE });

async function openBookWindow(page: Page, scenario: Scenario, limits: { upper: number | null; lower: number | null } = { upper: UPPER, lower: LOWER }): Promise<void> {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
  const windows: LayoutWindow[] = [chart, ...layout.windows.filter((window) => window.kind !== "chart"), { id: "book", link: null, kind: "book" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: limits.upper, lowerLimit: limits.lower, ...FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: bookSnapshot() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  pinQuote(scenario, CODE, BASE, 1000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "10호가");
  await canvasWindow(page, "book").evaluate((el) => { el.style.left = "960px"; el.style.width = "380px"; });
  await expect(page.getByTestId("book-window").locator(".mw-lr")).toHaveCount(20);
}

const book = (page: Page): Locator => page.getByTestId("book-window");

test("10호가창의 상한가·하한가 줄은 매도 10단 위와 매수 10단 아래에 간격 없이 붙고 주문 칸은 없다", async ({ page, scenario }) => {
  await openBookWindow(page, scenario);
  const window = book(page);
  const upper = limitRow(window, "upper");
  const lower = limitRow(window, "lower");
  await expect(upper).toContainText("91,000");
  await expect(upper.getByTestId("limit-row-tag")).toHaveText("상한");
  await expect(lower).toContainText("49,000");
  await expect(lower.getByTestId("limit-row-tag")).toHaveText("하한");
  await expect(window.locator("[data-order-cell]")).toHaveCount(0);
  const rows = window.locator(".mw-lr");
  const [top, first, last, bottom, frame] = await Promise.all([boxOf(upper), boxOf(rows.first()), boxOf(rows.last()), boxOf(lower), boxOf(window.locator(".bk-ladder"))]);
  expect(top.bottom).toBeCloseTo(first.top, 1);
  expect(last.bottom).toBeCloseTo(bottom.top, 1);
  expect(top.top - frame.top).toBeCloseTo(4, 1);
  expect(frame.bottom - bottom.bottom).toBeGreaterThanOrEqual(-0.5);
});

test("10호가창 높이가 모자라 단수를 줄여도 상한가·하한가 줄은 사다리 줄 밖으로 넘치지 않고 맨 위와 맨 아래에 남는다", async ({ page, scenario }) => {
  await openBookWindow(page, scenario);
  const window = book(page);
  const ladder = window.locator(".bk-ladder");
  const counts: number[] = [];
  for (const height of [520, 400, 300]) {
    await canvasWindow(page, "book").evaluate((el, value) => { el.style.height = `${value}px`; }, height);
    const measure = async () => {
      const [frame, top, first, last, bottom] = await Promise.all([boxOf(ladder), boxOf(limitRow(window, "upper")), boxOf(window.locator(".mw-lr").first()), boxOf(window.locator(".mw-lr").last()), boxOf(limitRow(window, "lower"))]);
      return { count: await window.locator(".mw-lr").count(), upperGap: top.bottom - first.top, lowerGap: bottom.top - last.bottom, aboveFrame: frame.top - top.top, belowFrame: bottom.bottom - frame.bottom };
    };
    await expect.poll(async () => {
      const m = await measure();
      return Math.max(Math.abs(m.upperGap), Math.abs(m.lowerGap), m.aboveFrame, m.belowFrame) <= 0.5;
    }, { message: `${height}px` }).toBe(true);
    counts.push((await measure()).count);
    await expect(limitRow(window, "upper")).toContainText("91,000");
    await expect(limitRow(window, "lower")).toContainText("49,000");
  }
  expect(counts.at(-1)).toBeLessThan(counts[0]!);
});

test("10호가창에서 상한가·하한가가 사다리 줄 안에 있으면 그 줄은 비어 같은 가격이 한 번만 나온다", async ({ page, scenario }) => {
  await openBookWindow(page, scenario, { upper: 71_000, lower: 69_100 });
  const window = book(page);
  await expect(limitRow(window, "upper")).toHaveAttribute("data-empty", "");
  await expect(limitRow(window, "lower")).toHaveAttribute("data-empty", "");
  const prices = (await ladderPrices(window)).filter((price) => price !== null);
  expect(prices).toHaveLength(20);
  expect(new Set(prices).size).toBe(20);
});

test("상한가·하한가 줄 모습을 다크와 화이트로 남긴다", async ({ page, scenario }, testInfo) => {
  ordersOn(scenario);
  tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "sell", LOWER, 3)]);
  await openOrderWindow(page, scenario);
  const order = win(page);
  await expect(limitRow(order, "upper")).toContainText("91,000");
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((next) => { document.documentElement.dataset.theme = next; }, theme);
    await order.screenshot({ path: testInfo.outputPath(`limit-order-${theme}.png`) });
  }
});

test("10호가창 상한가·하한가 줄 모습을 다크와 화이트로 남긴다", async ({ page, scenario }, testInfo) => {
  await openBookWindow(page, scenario);
  await expect(limitRow(book(page), "upper")).toContainText("91,000");
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((next) => { document.documentElement.dataset.theme = next; }, theme);
    await book(page).screenshot({ path: testInfo.outputPath(`limit-book-${theme}.png`) });
  }
});
