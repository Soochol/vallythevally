import type { Locator, Page } from "@playwright/test";
import type { TradingExecution } from "../src/api/generated/TradingExecution";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import { INNER_EDGE_TOLERANCE_PX } from "../src/features/order/nearestCell";
import { type Scenario, expect, fixedWait, pollSaved, SEARCH_BUTTON_TITLE } from "./harness";
import { type Api, accountData, BASE, cellAt, center, chipAt, CODE, commandOf, confirmOrdersOn, dragChip, holdOrderIntent, holdOrderWrite, intentIds, openOrder, openOrderWindow, ordersOn, otherAccount, SECOND_ACCOUNT, status, test, tradingApi, win, writesTo } from "./order-window";

const THREE = () => [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 69_900, 3), openOrder("0000003", "sell", 70_100, 4)];
const ROUTE_LABEL = { combined: "SOR", krx: "KRX", nxt: "NXT" } as const;
const RIGHT_EDGE_WIDTH = 280;
const CLOCK_START = new Date("2026-11-18T10:00:00+09:00");
const openOrderSeen = (api: ReturnType<typeof tradingApi>) => api.seen.filter((entry) => entry.path === "/api/trading/open-orders").length;

test("주문 한 건의 칩 메뉴 취소는 한 번에 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, THREE());
  await openOrderWindow(page, scenario);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  await page.getByRole("menu", { name: "주문 목록" }).getByRole("menuitem", { name: "5 취소" }).click();
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(1);
  expect(writesTo(api, "cancel")[0]!.body).toMatchObject({ orderNo: "0000001" });
});

test("한 건이든 두 건이든 이 가격 모두 취소는 한 번에 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 70_000, 7), openOrder("0000003", "sell", 70_100, 4)]);
  await openOrderWindow(page, scenario);
  await chipAt(page, "sell", 70_100).click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 가격 모두 취소" }).click();
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(1);
  expect(writesTo(api, "cancel")[0]!.body).toMatchObject({ side: "sell", price: 70_100 });
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 목록" });
  await menu.getByRole("menuitem", { name: "이 가격 모두 취소" }).click();
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(3);
  expect(writesTo(api, "cancel").slice(1).map((write) => write.body.orderNo).sort()).toEqual(["0000001", "0000002"]);
  await expect(menu).toHaveCount(0);
});

test("접수 합계 목록에서 값 글자를 눌러도 취소되지 않고 취소 글자를 눌러야 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, THREE());
  await openOrderWindow(page, scenario);
  const total = page.getByTestId("order-total-buy");
  await expect(total).toHaveText("8 (2)");
  await total.click();
  const menu = page.getByRole("menu", { name: "매수 접수 주문" });
  const rows = menu.getByTestId("order-list-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("70,000원");
  await expect(rows.first()).toContainText("5주");
  await rows.first().getByText("70,000원", { exact: true }).click();
  await expect(menu).toBeVisible();
  expect(api.writes).toHaveLength(0);
  await rows.first().getByRole("menuitem", { name: "취소" }).click();
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(1);
  expect(writesTo(api, "cancel")[0]!.body).toMatchObject({ orderNo: "0000001" });
});

test("1억원을 넘는 주문의 확인 상자에 종목 이름과 계좌 끝자리와 주문 경로가 보이고 확인 전 보내기 버튼은 다른 배경이다", async ({ page, scenario }) => {
  ordersOn(scenario);
  confirmOrdersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await page.getByLabel("수량", { exact: true }).fill("1429");
  await cellAt(page, "buy", 70_000).hover();
  await cellAt(page, "buy", 70_000).dblclick();
  const dialog = page.getByRole("dialog");
  const box = dialog.getByTestId("order-confirm");
  await expect(box).toContainText("삼성전자");
  await expect(box).toContainText("005930");
  await expect(box).toContainText("매수");
  await expect(box.getByTestId("order-confirm-amount")).toHaveText("100,030,000원");
  await expect(box.getByTestId("order-confirm-where")).toContainText("****-**01");
  const route = ROUTE_LABEL[(await win(page).getAttribute("data-venue")) as keyof typeof ROUTE_LABEL];
  await expect(box.getByTestId("order-confirm-where")).toContainText(`주문 경로 ${route}`);
  await expect(box.getByTestId("order-confirm-where")).toContainText("실전");
  const send = dialog.getByRole("button", { name: "매수 주문 보내기" });
  await expect(send).toBeDisabled();
  const background = () => send.evaluate((element) => getComputedStyle(element).backgroundColor);
  const before = await background();
  await dialog.getByRole("checkbox").check();
  await expect(send).toBeEnabled();
  await expect.poll(background).not.toBe(before);
  expect(writesTo(api, "place")).toHaveLength(0);
  await send.click();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ quantity: 1429, price: BASE });
});

test("주문이 거절되면 결과 막대가 닫을 때까지 남고 사다리 줄을 덮지 않는다", async ({ page, scenario }) => {
  await page.clock.install({ time: CLOCK_START });
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  api.placeReply = { state: "rejected", reason: "out_of_limit", orderNo: null };
  await cellAt(page, "sell", 70_300).dblclick();
  const bar = status(page);
  await expect(bar).toContainText("거절 · 상·하한가 범위를 벗어난 가격입니다");
  await page.clock.fastForward(60_000);
  await expect(bar).toBeVisible();
  const ladder = page.getByTestId("order-ladder");
  await ladder.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const lastRow = page.getByTestId("price-ladder").locator(".mw-lr").last();
  const barBox = (await bar.boundingBox())!;
  const rowBox = (await lastRow.boundingBox())!;
  expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(barBox.y + 0.5);
  const ladderBox = (await ladder.boundingBox())!;
  expect(ladderBox.y + ladderBox.height).toBeLessThanOrEqual(barBox.y + 0.5);
  await bar.getByRole("button", { name: "닫기" }).click();
  await expect(bar).toHaveCount(0);
});

test("답 없음 막대의 다시 보내기는 같은 명령 번호로 요청을 다시 보낸다", async ({ page, scenario }) => {
  await page.clock.install({ time: CLOCK_START });
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const intent = holdOrderIntent(scenario);
  await cellAt(page, "buy", 70_000).dblclick();
  await intent.received;
  await page.clock.fastForward(31_000);
  await expect(status(page)).toContainText("서버의 답을 받지 못했습니다");
  expect(intentIds(scenario)).toHaveLength(1);
  intent.release();
  await status(page).getByRole("button", { name: "다시 보내기" }).click();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  const [first, second] = intentIds(scenario);
  expect(second).toBe(first);
  await expect(status(page)).toContainText("접수");
});

test("답 없음 막대의 다시 보내기를 빠르게 두 번 눌러도 중복 주문을 보내지 않는다", async ({ page, scenario }) => {
  await page.clock.install({ time: CLOCK_START });
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const intent = holdOrderIntent(scenario);
  await cellAt(page, "buy", 70_000).dblclick();
  await intent.received;
  await page.clock.fastForward(31_000);
  await expect(status(page)).toContainText("서버의 답을 받지 못했습니다");
  expect(intentIds(scenario)).toHaveLength(1);
  intent.release();
  const retryButton = status(page).getByTestId("order-status-action");
  await retryButton.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });
  await expect(status(page)).toContainText("접수");
  expect(writesTo(api, "place")).toHaveLength(1);
  const [first, second] = intentIds(scenario);
  expect(intentIds(scenario)).toHaveLength(2);
  expect(second).toBe(first);
});

test("정정 직후 목록에 아직 없는 낙관적 주문이 든 가격도 끌어서 놓으면 그 가격 일괄 취소가 바로 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 69_900, 3)]);
  await openOrderWindow(page, scenario);
  await dragChip(page, chipAt(page, "buy", 69_900), await center(cellAt(page, "buy", 70_000)));
  await pollSaved(() => writesTo(api, "modify")).toHaveLength(1);
  api.open.splice(0, api.open.length, openOrder("0000001", "buy", 70_000, 5), openOrder("0000099", "buy", 70_000, 3));
  await expect(chipAt(page, "buy", 70_000)).toContainText("8");
  await dragChip(page, chipAt(page, "buy", 70_000), { x: 5, y: 5 });
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(2);
  expect(writesTo(api, "cancel").map((write) => write.body.orderNo).sort()).toEqual(["0000001", "0000099"]);
  await expect(status(page)).toContainText("취소 접수");
});

interface CellOverlap {
  readonly item: Locator;
  readonly pageX: number;
  readonly pageY: number;
  readonly position: { readonly x: number; readonly y: number };
}

async function stretchSellCells(page: Page, item: Locator, pastItemLeft: number): Promise<void> {
  const itemLeft = (await item.boundingBox())!.x;
  const sellLeft = await page.getByTestId("order-ladder").locator("[data-order-cell][data-side='sell']").first().evaluate((cell) => cell.getBoundingClientRect().left);
  await page.addStyleTag({ content: `.od.od > * { --od-cell-w: ${Math.floor(itemLeft - sellLeft) + pastItemLeft}px; }` });
}

const stretchSellCellsToJustBefore = (page: Page, item: Locator) => stretchSellCells(page, item, -1);

async function stretchSellCellsUnder(page: Page, item: Locator): Promise<void> {
  await stretchSellCells(page, item, Math.floor((await item.boundingBox())!.width / 2));
}

async function overlapPointInOrderCell(page: Page, items: Locator): Promise<CellOverlap> {
  const count = await items.count();
  const boxes: Array<{ index: number; text: string; box: { x: number; y: number; width: number; height: number } }> = [];
  for (let index = 0; index < count; index += 1) {
    const item = items.nth(index);
    const box = await item.boundingBox();
    if (!box) continue;
    boxes.push({ index, text: (await item.textContent())?.trim() ?? "", box });
    const hit = await page.evaluate(({ x, y, width, height }) => {
      const ladder = document.querySelector<HTMLElement>("[data-testid='order-ladder']");
      if (!ladder) return null;
      const ladderRect = ladder.getBoundingClientRect();
      const head = ladder.querySelector<HTMLElement>(".od-colhead")?.getBoundingClientRect();
      const visibleTop = head ? Math.max(ladderRect.top, head.bottom) : ladderRect.top;
      for (const element of ladder.querySelectorAll<HTMLElement>("[data-order-cell]")) {
        const rect = element.getBoundingClientRect();
        const left = Math.max(x, rect.left, ladderRect.left);
        const right = Math.min(x + width, rect.right, ladderRect.right);
        const top = Math.max(y, rect.top, visibleTop);
        const bottom = Math.min(y + height, rect.bottom, ladderRect.bottom);
        if (right - left >= 4 && bottom - top >= 4) {
          const pageX = (left + right) / 2;
          const pageY = (top + bottom) / 2;
          return { pageX, pageY, position: { x: pageX - x, y: pageY - y } };
        }
      }
      return null;
    }, box);
    if (hit !== null) return { item, ...hit };
  }
  const ladderInfo = await page.evaluate(() => {
    const ladder = document.querySelector<HTMLElement>("[data-testid='order-ladder']");
    return {
      ladder: ladder?.getBoundingClientRect() ?? null,
      head: ladder?.querySelector<HTMLElement>(".od-colhead")?.getBoundingClientRect() ?? null,
      firstSell: ladder?.querySelector<HTMLElement>("[data-order-cell][data-side='sell']")?.getBoundingClientRect() ?? null,
      firstBuy: ladder?.querySelector<HTMLElement>("[data-order-cell][data-side='buy']")?.getBoundingClientRect() ?? null,
    };
  });
  throw new Error(`주문 칸과 겹치는 항목이 없습니다: items=${JSON.stringify(boxes)} ladder=${JSON.stringify(ladderInfo)}`);
}

test("이 가격 모두 취소를 주문 칸 위에서 빠르게 두 번 눌러도 취소만 한 번 나가고 신규 주문은 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 70_000, 7)]);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, RIGHT_EDGE_WIDTH);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 목록" });
  const item = menu.getByRole("menuitem", { name: "이 가격 모두 취소" });
  const { position } = await overlapPointInOrderCell(page, item);
  const seenBefore = openOrderSeen(api);
  await item.dblclick({ position });
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(2);
  await pollSaved(() => openOrderSeen(api)).toBeGreaterThan(seenBefore);
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("order-queue")).toHaveCount(0);
  expect(writesTo(api, "place")).toHaveLength(0);
  await expect(status(page)).toContainText("취소 접수");
});

test("빈 곳 우클릭의 전체 모두 취소를 주문 칸 위에서 빠르게 두 번 눌러도 취소만 한 번 나가고 신규 주문은 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, THREE());
  await openOrderWindow(page, scenario);
  await cellAt(page, "sell", 70_300).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 취소" });
  const item = menu.getByRole("menuitem", { name: "전체 모두 취소" });
  const { position } = await overlapPointInOrderCell(page, item);
  const seenBefore = openOrderSeen(api);
  await item.dblclick({ position });
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(3);
  await pollSaved(() => openOrderSeen(api)).toBeGreaterThan(seenBefore);
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("order-queue")).toHaveCount(0);
  expect(writesTo(api, "place")).toHaveLength(0);
  await expect(status(page)).toContainText("취소 접수");
});

test("주문 한 건의 칩 메뉴 취소를 주문 칸 위에서 빠르게 두 번 눌러도 신규 주문은 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5)]);
  await openOrderWindow(page, scenario);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 목록" });
  const item = menu.getByRole("menuitem", { name: "5 취소" });
  const { position } = await overlapPointInOrderCell(page, item);
  const seenBefore = openOrderSeen(api);
  await item.dblclick({ position });
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(1);
  expect(writesTo(api, "cancel")[0]!.body).toMatchObject({ orderNo: "0000001" });
  await pollSaved(() => openOrderSeen(api)).toBeGreaterThan(seenBefore);
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("order-queue")).toHaveCount(0);
  expect(writesTo(api, "place")).toHaveLength(0);
});

test("이 가격 모두 취소를 주문 칸 위에서 빠르게 네 번 눌러도 취소만 한 번 나가고 신규 주문은 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 70_000, 7)]);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, RIGHT_EDGE_WIDTH);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 목록" });
  const item = menu.getByRole("menuitem", { name: "이 가격 모두 취소" });
  const { pageX, pageY } = await overlapPointInOrderCell(page, item);
  const seenBefore = openOrderSeen(api);
  await page.mouse.move(pageX, pageY);
  for (const clickCount of [1, 2, 3, 4]) {
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
  }
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(2);
  await pollSaved(() => openOrderSeen(api)).toBeGreaterThan(seenBefore);
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("order-queue")).toHaveCount(0);
  expect(writesTo(api, "place")).toHaveLength(0);
  await expect(status(page)).toContainText("취소 접수");
});

test("접수 합계 목록의 줄 취소를 빠르게 두 번 눌러도 취소만 한 번 나가고 뒤따르는 더블클릭이 전달되지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 69_900, 3)]);
  await openOrderWindow(page, scenario);
  await page.evaluate(() => {
    (window as unknown as { __dblclicks: number }).__dblclicks = 0;
    document.addEventListener("dblclick", () => {
      (window as unknown as { __dblclicks: number }).__dblclicks += 1;
    });
  });
  await page.getByTestId("order-total-buy").click();
  const menu = page.getByRole("menu", { name: "매수 접수 주문" });
  const item = menu.getByRole("menuitem", { name: "70,000원 · 5 취소" });
  const seenBefore = openOrderSeen(api);
  await item.dblclick();
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(1);
  expect(writesTo(api, "cancel")[0]!.body).toMatchObject({ orderNo: "0000001" });
  await pollSaved(() => openOrderSeen(api)).toBeGreaterThan(seenBefore);
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("order-queue")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __dblclicks: number }).__dblclicks)).toBe(0);
  expect(writesTo(api, "place")).toHaveLength(0);
});

test("메뉴로 취소한 뒤 새로 더블클릭하면 신규 주문이 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 70_000, 7)]);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, RIGHT_EDGE_WIDTH);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 목록" });
  const item = menu.getByRole("menuitem", { name: "이 가격 모두 취소" });
  const { position } = await overlapPointInOrderCell(page, item);
  const seenBefore = openOrderSeen(api);
  await item.dblclick({ position });
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(2);
  await pollSaved(() => openOrderSeen(api)).toBeGreaterThan(seenBefore);
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("order-queue")).toHaveCount(0);
  expect(writesTo(api, "place")).toHaveLength(0);
  await cellAt(page, "sell", 70_300).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ side: "sell", price: 70_300, quantity: 10 });
});

test("주문 응답 전에 다른 종목으로 전환해도 이전 종목의 거절 결과가 새 종목 창 상태 줄에 남는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  scenario.reply((url) => url.pathname === "/api/symbols/000660/order-book", {
    body: { symbol: "000660", asks: [{ price: 196_100, quantity: 100 }], bids: [{ price: 196_000, quantity: 100 }], totalAskQuantity: 100, totalBidQuantity: 100, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
  });
  scenario.reply((url) => url.pathname === "/api/symbols/000660/trades", { body: { symbol: "000660", venue: "combined", trades: [], skippedRows: 0 } });
  const pendingPlace = holdOrderWrite(scenario, "place");

  await openOrderWindow(page, scenario);
  await cellAt(page, "sell", 70_300).dblclick();
  await pendingPlace.received;

  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill("000660");
  await dialog.getByRole("option").filter({ hasText: "000660" }).click();
  await expect(win(page)).toHaveAttribute("data-symbol", "000660");

  pendingPlace.reply({ body: commandOf("sell", { state: "rejected", reason: "out_of_limit", orderNo: null }) });

  const bar = status(page);
  await expect(bar).toContainText("삼성전자 · 거절");
  await bar.getByRole("button", { name: "닫기" }).click();
  await expect(bar).toHaveCount(0);
});

test("정정 고액 확인 상자의 주문 경로는 창의 경로가 아니라 원주문의 거래소를 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  confirmOrdersOn(scenario);
  tradingApi(scenario, [openOrder("0000007", "buy", 70_000, 1500)]);
  await openOrderWindow(page, scenario);
  expect(await win(page).getAttribute("data-venue")).toBe("combined");
  await dragChip(page, chipAt(page, "buy", 70_000), await center(cellAt(page, "buy", 69_900)));
  const where = page.getByRole("dialog").getByTestId("order-confirm-where");
  await expect(where).toContainText("주문 경로 KRX");
  await expect(where).not.toContainText("SOR");
  await expect(page.getByRole("dialog").getByTestId("order-confirm")).toContainText("정정");
});

async function expectDblClickClosesWithoutOrder(page: Page, scenario: Scenario, api: Api, layer: Locator, item: Locator, position: { readonly x: number; readonly y: number }): Promise<void> {
  await item.dblclick({ position });
  await expect(layer).toHaveCount(0);
  await fixedWait(page, 200, "더블클릭 뒤 지연된 신규 주문 요청이 없는지 확인");
  expect(intentIds(scenario)).toHaveLength(0);
  expect(writesTo(api, "place")).toHaveLength(0);
}

const SAMPLE_SYMBOLS = [
  { code: CODE, name: "삼성전자" },
  { code: "000660", name: "SK하이닉스" },
  { code: "035420", name: "NAVER" },
  { code: "005380", name: "현대차" },
  { code: "051910", name: "LG화학" },
] as const;

const makeHolding = (code: string, name: string, index: number): TradingHolding => ({
  code,
  name,
  quantity: 100 - index * 10,
  sellableQuantity: 100 - index * 10,
  averagePrice: BASE,
  currentPrice: BASE,
  evaluationProfit: 0,
  profitRateCenti: 0,
});

const makeFill = (code: string, name: string, index: number): TradingExecution => ({
  orderNo: `000010${index}`,
  code,
  name,
  side: "buy",
  quantity: 5,
  price: BASE,
  time: `09300${9 - index}`,
  venue: "krx",
});

test("겹친 자리: 보유 패널 종목 이름을 주문 칸 위에서 더블클릭해도 신규 주문이 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = SAMPLE_SYMBOLS.map((symbol, index) => makeHolding(symbol.code, symbol.name, index));
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, 360);
  await page.getByTestId("account-tab-holdings").click();
  const panel = page.getByTestId("account-panel");
  await expect(panel).toBeVisible();
  const overlap = await overlapPointInOrderCell(page, panel.locator(".od-symbol", { hasText: "삼성전자" }));
  await expectDblClickClosesWithoutOrder(page, scenario, api, panel, overlap.item, overlap.position);
});

test("겹친 자리: 미체결 패널 종목 이름을 주문 칸 위에서 더블클릭해도 신규 주문이 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, SAMPLE_SYMBOLS.map((symbol, index) => ({
    ...openOrder(`000000${index + 1}`, "buy", 70_000, 5),
    code: symbol.code,
    name: symbol.name,
    orderedAt: `10000${9 - index}`,
  })));
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, 400);
  await page.getByTestId("account-tab-open").click();
  const panel = page.getByTestId("account-panel");
  await expect(panel).toBeVisible();
  const target = panel.locator(".od-symbol", { hasText: "삼성전자" });
  await stretchSellCellsUnder(page, target);
  const overlap = await overlapPointInOrderCell(page, target);
  await expectDblClickClosesWithoutOrder(page, scenario, api, panel, overlap.item, overlap.position);
});

test("겹친 자리: 내 체결 패널 종목 이름을 주문 칸 위에서 더블클릭해도 신규 주문이 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.executions = SAMPLE_SYMBOLS.map((symbol, index) => makeFill(symbol.code, symbol.name, index));
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, 397);
  await page.getByTestId("account-tab-fills").click();
  const panel = page.getByTestId("account-panel");
  await expect(panel).toBeVisible();
  const target = panel.locator(".od-symbol", { hasText: "삼성전자" });
  await stretchSellCellsToJustBefore(page, target);
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const position = { x: 0.5, y: box!.height / 2 };
  const withinSellTolerance = await page.evaluate(({ clickX, clickY, tolerance }) => {
    const ladder = document.querySelector<HTMLElement>("[data-testid='order-ladder']");
    if (!ladder) return false;
    const ladderRect = ladder.getBoundingClientRect();
    const head = ladder.querySelector<HTMLElement>(".od-colhead")?.getBoundingClientRect();
    const visibleTop = head ? Math.max(ladderRect.top, head.bottom) : ladderRect.top;
    if (clickY < visibleTop || clickY > ladderRect.bottom) return false;
    for (const cell of ladder.querySelectorAll<HTMLElement>("[data-order-cell][data-side='sell']")) {
      const rect = cell.getBoundingClientRect();
      if (clickY >= rect.top && clickY <= rect.bottom && clickX >= rect.left && clickX - rect.right <= tolerance) {
        return true;
      }
    }
    return false;
  }, { clickX: box!.x + position.x, clickY: box!.y + position.y, tolerance: INNER_EDGE_TOLERANCE_PX });
  expect(withinSellTolerance).toBe(true);
  await expectDblClickClosesWithoutOrder(page, scenario, api, panel, target, position);
});

test("겹친 자리: 주문 계좌 항목을 주문 칸 위에서 더블클릭해도 신규 주문이 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario, [
    otherAccount({ keyId: "k2", alias: "위탁 2", accountTail: "05" }),
    otherAccount({ keyId: "k3", alias: "위탁 3", accountTail: "06" }),
    otherAccount({ keyId: "k4", alias: "위탁 4", accountTail: "07" }),
  ], "01", "키 1");
  const api = tradingApi(scenario);
  api.accounts[SECOND_ACCOUNT] = accountData({ open: [], holdings: [], executions: [], orderable: { cashAmount: 10_000_000 } });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, 360);
  await page.locator('button[data-testid="account-label"]').click();
  const menu = page.getByTestId("account-menu");
  await expect(menu).toBeVisible();
  const overlap = await overlapPointInOrderCell(page, menu.getByTestId("account-option"));
  await expectDblClickClosesWithoutOrder(page, scenario, api, menu, overlap.item, overlap.position);
});

test("겹친 자리: 종목 찾기 결과를 주문 칸 위에서 더블클릭해도 신규 주문이 나가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  const searchRows = [
    ...SAMPLE_SYMBOLS.slice(1),
    SAMPLE_SYMBOLS[0],
  ].map((symbol) => ({ code: symbol.code, name: symbol.name, kind: "common", market: "kospi", nxtEnabled: false }));
  scenario.reply((url) => url.pathname === "/api/symbols" && url.searchParams.get("q") === "겹침", {
    body: searchRows,
  });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, true, 360);
  await page.getByTestId("window-head-symbol").click();
  const popover = page.getByTestId("inline-symbol-popover");
  await expect(popover).toBeVisible();
  await page.getByTestId("window-head-symbol-input").fill("겹침");
  const target = popover.getByRole("option", { name: /삼성전자/ });
  await expect(target).toBeVisible();
  const overlap = await overlapPointInOrderCell(page, target);
  await expectDblClickClosesWithoutOrder(page, scenario, api, popover, overlap.item, overlap.position);
});
