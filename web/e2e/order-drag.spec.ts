import type { Locator, Page } from "@playwright/test";
import { ACCOUNT, cellAt, center, chipAt, commandOf, dragChip, openOrder, openOrderWindow, ordersOn, status, tradingApi, win, writesTo } from "./order-window";
import { openSystemSettings } from "./system-menu";
import { expect, pollSaved, type Scenario, test } from "./harness";

const ghostOf = (page: Page): Locator => page.getByTestId("order-ghost");
const SAMPLE = () => [openOrder("0000001", "buy", 70_000, 5), openOrder("0000002", "buy", 70_000, 7), openOrder("0000003", "buy", 69_900, 3)];
const REACH_PX = 16;

async function expectGhostBeside(page: Page, pointer: { x: number; y: number }): Promise<void> {
  const viewport = page.viewportSize()!;
  await expect(async () => {
    const box = (await ghostOf(page).boundingBox())!;
    const gapX = Math.max(box.x - pointer.x, pointer.x - (box.x + box.width));
    const gapY = Math.max(box.y - pointer.y, pointer.y - (box.y + box.height));
    expect(gapX).toBeGreaterThan(0);
    expect(gapX).toBeLessThanOrEqual(REACH_PX);
    expect(gapY).toBeGreaterThan(0);
    expect(gapY).toBeLessThanOrEqual(REACH_PX);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }).toPass();
  expect(await ghostOf(page).evaluate((node) => node.matches(":popover-open"))).toBe(true);
}

const SOURCES = [
  { name: "주문 칩", pick: async (page: Page) => chipAt(page, "buy", 70_000) },
  { name: "합계 칸", pick: async (page: Page) => page.getByTestId("order-total-buy") },
  {
    name: "주문 목록 항목",
    pick: async (page: Page) => {
      await chipAt(page, "buy", 70_000).click({ button: "right" });
      return page.getByRole("menuitem", { name: "7 취소" });
    },
  },
];

for (const source of SOURCES) test(`${source.name}을 끌면 미리보기가 최상위 층에서 포인터 옆, 화면 안에 보인다`, async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario, SAMPLE());
  await openOrderWindow(page, scenario);
  expect((await win(page).boundingBox())!.y).toBeGreaterThan(200);
  const to = await center(cellAt(page, "buy", 69_800));
  await dragChip(page, await source.pick(page), to, false);
  await expectGhostBeside(page, to);
  const viewport = page.viewportSize()!;
  const corner = { x: viewport.width - 4, y: viewport.height - 4 };
  await page.mouse.move(corner.x, corner.y, { steps: 4 });
  await expectGhostBeside(page, corner);
  await page.keyboard.press("Escape");
  await expect(ghostOf(page)).toHaveCount(0);
});

test("끄는 동안 포인터 이동은 사다리 배치를 읽지 않고 놓을 곳이 바뀔 때만 미리보기를 다시 그린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario, SAMPLE());
  await openOrderWindow(page, scenario);
  const first = await center(cellAt(page, "buy", 69_800));
  const second = await center(cellAt(page, "buy", 69_700));
  await dragChip(page, chipAt(page, "buy", 70_000), first, false);
  await expect(ghostOf(page)).toContainText("정정 → 69,800");
  await page.evaluate(() => {
    const seen = { reads: 0, redraws: 0 };
    Object.assign(window, { dragSeen: seen });
    const rect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.closest('[data-testid="order-ladder"], [data-testid="order-ghost"]')) seen.reads += 1;
      return rect.call(this);
    };
    const fromPoint = document.elementFromPoint.bind(document);
    document.elementFromPoint = (x, y) => {
      seen.reads += 1;
      return fromPoint(x, y);
    };
    const ghost = document.querySelector('[data-testid="order-ghost"]')!;
    new MutationObserver((records) => {
      seen.redraws += records.filter((record) => record.attributeName !== "style").length;
    }).observe(ghost, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const seen = () => page.evaluate(() => ({ ...(window as unknown as { dragSeen: { reads: number; redraws: number } }).dragSeen }));
  for (const offset of [-3, 3, -2, 2]) await page.mouse.move(first.x + offset, first.y + offset / 2, { steps: 3 });
  expect(await seen()).toEqual({ reads: 0, redraws: 0 });
  await page.mouse.move(second.x, second.y, { steps: 8 });
  await expect(ghostOf(page)).toContainText("정정 → 69,700");
  const after = await seen();
  expect(after.reads).toBe(0);
  expect(after.redraws).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
});

test("전체 호가를 끄는 중에 스크롤하면 같은 자리의 새 가격이 놓을 곳이 된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, SAMPLE());
  await openOrderWindow(page, scenario);
  await page.getByTestId("order-explorer").click();
  await expect(chipAt(page, "buy", 70_000)).toBeVisible();
  const to = await center(cellAt(page, "buy", 69_800));
  await dragChip(page, chipAt(page, "buy", 70_000), to, false);
  await expect(ghostOf(page)).toContainText("정정 → 69,800");
  await page.getByTestId("order-ladder").evaluate((element) => {
    const row = element.querySelector<HTMLElement>(".mw-lr")!;
    element.scrollTop += row.offsetHeight * 2;
  });
  await expect(ghostOf(page)).toContainText("정정 → 69,600");
  await page.mouse.up();
  await expect.poll(() => writesTo(api, "modify").map((write) => write.body.price)).toEqual([69_600, 69_600]);
});

async function openWithOrders(page: Page, scenario: Scenario) {
  ordersOn(scenario);
  const api = tradingApi(scenario, [...SAMPLE(), openOrder("0000004", "sell", 70_300, 4)]);
  await openOrderWindow(page, scenario);
  return api;
}

const dragListed = async (page: Page, to: { x: number; y: number }) => {
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  await dragChip(page, page.getByRole("menuitem", { name: "7 취소" }), to, false);
};

test("목록 항목을 놓을 수 있는 칸에 올리면 떠난 자리, 놓을 줄, 놓인 뒤 모습이 보이고 새 주문 미리보기는 없다", async ({ page, scenario }) => {
  await openWithOrders(page, scenario);
  await dragListed(page, await center(cellAt(page, "buy", 69_800)));
  await expect(ghostOf(page)).toHaveText("1건 정정 → 69,800매수 7주");
  await expect(ghostOf(page)).toHaveAttribute("data-tone", "modify");
  await expect(chipAt(page, "buy", 70_000)).toHaveText("12 → 5");
  await expect(chipAt(page, "buy", 70_000)).toHaveCSS("border-top-style", "dashed");
  await expect(page.getByTestId("order-ladder")).toHaveAttribute("data-drag-side", "buy");
  await expect(cellAt(page, "buy", 69_800).getByTestId("order-drop")).toHaveText("+7");
  await expect(cellAt(page, "buy", 69_800)).toHaveAttribute("data-target", "");
  await expect(page.getByTestId("order-preview")).toBeHidden();
  expect(await cellAt(page, "sell", 69_800).evaluate((node) => getComputedStyle(node).backgroundImage)).toContain("repeating-linear-gradient");
  await page.mouse.move((await center(cellAt(page, "buy", 69_900))).x, (await center(cellAt(page, "buy", 69_900))).y);
  await expect(cellAt(page, "buy", 69_900).getByTestId("order-drop")).toHaveText("3 → 10");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("order-drop")).toHaveCount(0);
  await expect(page.getByTestId("order-ladder")).not.toHaveAttribute("data-drag-side", "buy");
  await expect(chipAt(page, "buy", 70_000)).toHaveText("12");
});

test("반대쪽 칸과 머리줄에서는 강조가 없고 금지 모양이며 놓아도 요청이 없다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  await dragListed(page, await center(cellAt(page, "sell", 70_300)));
  await expect(ghostOf(page)).toHaveText("매도 칸에는 놓을 수 없습니다놓으면 아무 일도 없습니다");
  await expect(ghostOf(page)).toHaveAttribute("data-tone", "stay");
  await expect(page.locator("[data-order-cell][data-target]")).toHaveCount(0);
  await expect(page.getByTestId("order-ladder")).toHaveCSS("cursor", "not-allowed");
  const head = await center(page.getByTestId("order-colhead"));
  await page.mouse.move(head.x, head.y, { steps: 4 });
  await expect(ghostOf(page)).toHaveText("여기서 놓으면 그만둡니다");
  await page.mouse.up();
  await expect(ghostOf(page)).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
});

test("사다리 밖에서는 사다리 둘레에 취소 틀이 생기고 알약이 취소를 알린다", async ({ page, scenario }) => {
  await openWithOrders(page, scenario);
  await dragListed(page, { x: 5, y: 5 });
  await expect(ghostOf(page)).toHaveText("놓으면 1건 취소매수 7주 · 70,000");
  await expect(ghostOf(page)).toHaveAttribute("data-tone", "cancel");
  const frame = () => page.getByTestId("order-ladder").evaluate((node) => getComputedStyle(node.parentElement!, "::after").borderTopStyle);
  expect(await frame()).toBe("dashed");
  await page.keyboard.press("Escape");
  expect(await frame()).not.toBe("dashed");
});

test("목록이 덮었던 자리 아래 칸에 놓으면 그 주문을 정정한다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 목록" });
  const box = (await menu.boundingBox())!;
  const covered = await page.locator('[data-order-cell][data-side="buy"]').evaluateAll((cells, area) => cells
    .map((node) => ({ price: node.getAttribute("data-price")!, rect: node.getBoundingClientRect() }))
    .filter(({ price, rect }) => price !== "70000" && rect.left + rect.width / 2 > area.x && rect.left + rect.width / 2 < area.x + area.width && rect.top > area.y && rect.bottom < area.y + area.height)
    .map(({ price }) => Number(price)), box);
  expect(covered.length).toBeGreaterThan(0);
  const price = covered.at(-1)!;
  await dragChip(page, menu.getByRole("menuitem", { name: "7 취소" }), await center(cellAt(page, "buy", price)), false);
  await expect(ghostOf(page)).toContainText(`1건 정정 → ${price.toLocaleString("ko-KR")}`);
  await page.mouse.up();
  await expect.poll(() => writesTo(api, "modify").map((write) => write.body)).toMatchObject([{ orderNo: "0000002", price }]);
});

test("합계 칸을 끌면 그 쪽 칩이 모두 점선이 되고 합계 줄에 놓으면 그만둔다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  const total = page.getByTestId("order-total-buy");
  const from = await center(total);
  await dragChip(page, total, { x: from.x - 90, y: from.y }, false);
  await expect(ghostOf(page)).toHaveText("여기서 놓으면 그만둡니다");
  for (const price of [70_000, 69_900]) await expect(chipAt(page, "buy", price)).toHaveAttribute("data-departing", "");
  await expect(chipAt(page, "sell", 70_300)).not.toHaveAttribute("data-departing", "");
  await expect(page.locator(".od-footer")).toHaveCSS("cursor", "not-allowed");
  await page.mouse.up();
  await expect(ghostOf(page)).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
});

test("호가 가격의 주문 목록은 취소 글자를 오른쪽 끝에 맞춘다", async ({ page, scenario }) => {
  await openWithOrders(page, scenario);
  await chipAt(page, "buy", 70_000).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "주문 목록" });
  for (const name of ["5 취소", "7 취소"]) {
    const item = menu.getByRole("menuitem", { name });
    const verb = (await item.getByText("취소", { exact: true }).boundingBox())!;
    const box = (await item.boundingBox())!;
    const padding = await item.evaluate((node) => parseFloat(getComputedStyle(node).paddingRight));
    expect(Math.abs(box.x + box.width - padding - (verb.x + verb.width))).toBeLessThanOrEqual(1);
  }
});

const dragTotal = async (page: Page, price: number, release = true) =>
  dragChip(page, page.getByTestId("order-total-buy"), await center(cellAt(page, "buy", price)), release);

const modifies = (api: ReturnType<typeof tradingApi>) => writesTo(api, "modify").map((write) => [write.body.orderNo, write.body.price]);

test("매수 합계 칸을 매수 가격 칸에 놓으면 매수 미체결 전부를 차례로 정정하고 결과를 한 줄로 합친다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  await dragTotal(page, 69_800, false);
  await expect(ghostOf(page)).toHaveText("매수 3건 모두 정정 → 69,80015주 · 70,000 2건 · 69,900 1건");
  await expect(cellAt(page, "buy", 69_800).getByTestId("order-drop")).toHaveText("15");
  await page.mouse.up();
  await expect(status(page)).toContainText("매수 3건 정정 접수 → 69,800");
  expect(modifies(api)).toEqual([["0000001", 69_800], ["0000002", 69_800], ["0000003", 69_800]]);
  expect(new Set(writesTo(api, "modify").map((write) => write.body.commandId)).size).toBe(3);
  await expect(page.getByTestId("order-confirm")).toHaveCount(0);
});

test("이미 그 가격인 주문은 빼고 정정한다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  await dragTotal(page, 69_900, false);
  await expect(ghostOf(page)).toHaveText("매수 2건 정정 → 69,90012주 · 1건은 이미 이 가격");
  await expect(cellAt(page, "buy", 69_900).getByTestId("order-drop")).toHaveText("3 → 15");
  await page.mouse.up();
  await expect(status(page)).toContainText("매수 2건 정정 접수 → 69,900");
  expect(modifies(api)).toEqual([["0000001", 69_900], ["0000002", 69_900]]);
});

test("일부가 거절되면 원래 가격에 남았다고 알리고 다시 보내기는 실패한 주문만 보낸다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  const rejected = new Set(["0000003"]);
  scenario.on((url) => url.pathname === "/api/trading/commands/modify", (request) => {
    const body = request.postDataJSON() as { orderNo: string; price: number };
    api.writes.push({ path: "/api/trading/commands/modify", body, header: undefined, account: null });
    const refused = rejected.delete(body.orderNo);
    return { body: commandOf("modify", { price: body.price, targetOrderNo: body.orderNo, ...(refused ? { state: "rejected", reason: "buy_over_buying_power", orderNo: null } : { orderNo: `9${body.orderNo.slice(1)}` }) }) };
  });
  await dragTotal(page, 69_800);
  await expect(status(page)).toContainText("매수 2건 정정 접수 → 69,800 · 1건 실패(69,900에 그대로) · 매수 가능 금액을 넘습니다");
  await expect(chipAt(page, "buy", 69_900)).toHaveAttribute("data-failed", "");
  await status(page).getByRole("button", { name: "1건 다시 보내기" }).click();
  await expect.poll(() => modifies(api).slice(3)).toEqual([["0000003", 69_800]]);
});

test("그사이 체결되어 새 미체결 목록에 없는 주문은 보내지 않고 제외로 세며 뒤따르는 체결 알림이 요약을 덮지 않는다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  await dragTotal(page, 69_800, false);
  const filled = api.open.find((order) => order.orderNo === "0000002")!;
  const remaining = api.open.filter((order) => order !== filled);
  const listing = () => scenario.hold((url) => url.pathname === "/api/trading/open-orders");
  const listedBeforeSending = listing();
  let listedAfterSending: ReturnType<typeof listing> | undefined;
  scenario.on((url) => url.pathname === "/api/trading/commands/modify", (request) => {
    listedAfterSending ??= listing();
    const body = request.postDataJSON() as { orderNo: string; price: number };
    api.writes.push({ path: "/api/trading/commands/modify", body, header: undefined, account: null });
    return { body: commandOf("modify", { price: body.price, targetOrderNo: body.orderNo }) };
  });
  api.executions = [{ orderNo: filled.orderNo, code: filled.code, name: filled.name, side: filled.side, quantity: filled.quantity, price: filled.price, time: "100100", venue: filled.venue }];
  await page.mouse.up();
  listedBeforeSending.reply({ body: { accountRef: ACCOUNT, orders: remaining } });
  const summary = "매수 2건 정정 접수 → 69,800 · 1건은 그사이 체결되어 제외";
  await expect(status(page)).toContainText(summary);
  expect(modifies(api)).toEqual([["0000001", 69_800], ["0000003", 69_800]]);
  await expect(page.getByTestId("account-tab-fills")).toHaveAccessibleName("내 체결 1");
  await listedAfterSending!.received;
  listedAfterSending!.reply({ body: { accountRef: ACCOUNT, orders: remaining } });
  await expect(chipAt(page, "buy", 70_000)).toHaveCount(0);
  await expect(status(page)).toContainText(summary);
});

async function turnOnConfirm(page: Page): Promise<void> {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dialog.getByRole("tab", { name: /^일반/ }).click();
  const toggle = dialog.getByRole("switch", { name: "주문 확인" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

const confirmDialog = (page: Page) => page.getByRole("dialog").filter({ has: page.getByTestId("order-confirm") });

test("주문 확인을 켜면 저장되어 새로 고쳐도 남고 전체 정정은 확인해야 나간다", async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  await turnOnConfirm(page);
  await pollSaved(() => scenario.documents.uiState()["orderSettings"]).toMatchObject({ confirmOrders: true });
  await page.reload();
  await expect(chipAt(page, "buy", 70_000)).toBeVisible();
  await dragTotal(page, 69_800);
  await expect(page.getByTestId("order-confirm-detail")).toHaveText("3건 · 15주 → 69,800원");
  await confirmDialog(page).getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.getByTestId("order-confirm")).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
  await dragTotal(page, 69_800);
  await confirmDialog(page).getByRole("button", { name: "매수 3건 정정 보내기" }).click();
  await expect.poll(() => modifies(api)).toHaveLength(3);
});

const CONFIRMED_SENDS = [
  { name: "신규 주문", write: "place", button: "매수 주문 보내기", act: async (page: Page) => cellAt(page, "buy", 69_800).dblclick() },
  { name: "끌기 정정", write: "modify", button: "매수 2건 정정 보내기", act: async (page: Page) => dragChip(page, chipAt(page, "buy", 70_000), await center(cellAt(page, "buy", 69_800))) },
  { name: "목록 취소", write: "cancel", button: "매수 취소 보내기", act: async (page: Page) => { await chipAt(page, "buy", 70_000).click({ button: "right" }); await page.getByRole("menuitem", { name: "7 취소" }).click(); } },
  { name: "끌어 놓아 취소", write: "cancel-batch", button: "매수 2건 취소 보내기", act: async (page: Page) => dragChip(page, chipAt(page, "buy", 70_000), { x: 5, y: 5 }) },
];

for (const send of CONFIRMED_SENDS) test(`주문 확인을 켜면 ${send.name}은 확인한 뒤에만 나간다`, async ({ page, scenario }) => {
  const api = await openWithOrders(page, scenario);
  await turnOnConfirm(page);
  await send.act(page);
  await expect(page.getByTestId("order-confirm")).toBeVisible();
  expect(api.writes).toHaveLength(0);
  await confirmDialog(page).getByRole("button", { name: send.button }).click();
  await expect.poll(() => writesTo(api, send.write).length).toBeGreaterThan(0);
});
