import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { BASE, CODE, openOrderWindow, ordersOn, SETTINGS, test, tradingApi, writesTo } from "./order-window";
import { cell, expect, pollSaved, reloadChart, type Scenario, windowHeaderById } from "./harness";
import { grabPoint } from "./window-grab";
import { toasts } from "./fixtures/toasts";

const OTHER = "000660";
const frame = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"]`);
const quantity = (window: Locator) => window.getByRole("textbox", { name: "수량", exact: true });
const buyCell = (window: Locator) => window.locator(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`);

async function moveOnto(page: Page, locator: Locator): Promise<void> {
  const box = (await locator.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
}

async function addOtherSet(page: Page): Promise<void> {
  await page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${OTHER}"]`).hover();
  await page.mouse.down();
  await moveOnto(page, cell(page));
  await moveOnto(page, page.locator('[data-symbol-set-zone="left"]'));
  await expect(page.locator("[data-symbol-set-preview]")).toBeVisible();
  await page.mouse.up();
  await expect(frame(page, "order-2").getByTestId("order-window")).not.toHaveAttribute("data-keyless");
  await expect(frame(page, "order-2").getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
}

test("한 벌 더 놓은 호가주문창은 놓은 종목으로, 원래 호가주문창은 원래 종목으로 주문하고 수량 초안은 넘어가지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  const watchlists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ revision: watchlists.revision + 1, lists: [{ id: "main", name: "기본", symbols: [OTHER] }] });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) => [
    ...windows.map((window): LayoutWindow => ({ ...window, link: "a" })),
    { id: "watchlist", link: "a", kind: "watchlist" },
  ]);
  const original = frame(page, "order");
  const added = frame(page, "order-2");
  await quantity(original).fill("37");

  await addOtherSet(page);
  await expect(quantity(added)).toHaveValue("10");
  await expect(quantity(original)).toHaveValue("37");
  await expect(original.getByTestId("order-window")).toHaveAttribute("data-symbol", CODE);
  await expect(added.getByTestId("order-window")).toHaveAttribute("data-symbol", OTHER);

  await buyCell(added).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  await buyCell(original).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(2);
  expect(writesTo(api, "place").map(({ body }) => [body.code, body.quantity])).toEqual([[OTHER, 10], [CODE, 37]]);
  expect(api.kiwoomOrders.map(({ body }) => [body.stk_cd?.slice(0, 6), body.ord_qty])).toEqual([[OTHER, "10"], [CODE, "37"]]);

  await quantity(added).fill("999");
  await buyCell(added).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(3);
  await added.getByRole("button", { name: /^호가주문( \d+)? 닫기$/ }).click({ modifiers: ["Shift"] });
  await expect(added).toHaveCount(0);
  await addOtherSet(page);
  await expect(quantity(added)).toHaveValue("10");
});

const CHARTLESS_SETS = [
  { title: "원래 차트를 넣어 둔", tucked: true },
  { title: "원래 차트가 없는", tucked: false },
] as const;

for (const { title, tucked } of CHARTLESS_SETS) {
  test(`${title} 채 한 벌 더 놓아 저장한 새 호가주문창은 다른 브라우저에서 열어도 놓은 종목으로 주문한다`, async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    const watchlists = scenario.documents.watchlists();
    scenario.documents.saveWatchlists({ revision: watchlists.revision + 1, lists: [{ id: "main", name: "기본", symbols: [OTHER] }] });
    await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) => [
      ...windows.map((window): LayoutWindow => ({ ...window, link: window.id === "cell-0" ? "a" : "b" })),
      ...(tucked ? [{ id: "cell-1", link: "b", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS } satisfies LayoutWindow] : []),
      { id: "watchlist", link: "b", kind: "watchlist" },
    ]);
    if (tucked) {
      const room = (await page.getByRole("main", { name: "작업 영역" }).boundingBox())!;
      const from = await grabPoint(windowHeaderById(page, "cell-1"));
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(room.x + room.width * 0.4, room.y + room.height - 4, { steps: 8 });
      await page.mouse.up();
      await expect(page.locator('[data-tucked-tag="cell-1"]')).toBeVisible();
    }
    const added = frame(page, "order-2");
    await addOtherSet(page);
    await page.keyboard.press("Control+s");
    await expect(page.getByText(/저장함$/).first()).toBeVisible();
    await page.evaluate(() => localStorage.clear());
    await reloadChart(page);
    await expect(added.getByTestId("order-window")).not.toHaveAttribute("data-keyless");
    await expect(added.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
    await expect(frame(page, "order").getByTestId("order-window")).not.toHaveAttribute("data-keyless");
    await buyCell(added).dblclick();
    await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
    await buyCell(frame(page, "order")).dblclick();
    await pollSaved(() => writesTo(api, "place")).toHaveLength(2);
    expect(writesTo(api, "place").map(({ body }) => body.code)).toEqual([OTHER, CODE]);
  });
}

const NORMAL_ORDER = { id: "normal_order", link: "b", kind: "normal_order" } satisfies LayoutWindow;

async function openSetWithNormalOrder(page: Page, scenario: Scenario, extra: LayoutWindow[]): Promise<void> {
  const watchlists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({ revision: watchlists.revision + 1, lists: [{ id: "main", name: "기본", symbols: [OTHER] }] });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) => [
    ...windows.map((window): LayoutWindow => ({ ...window, link: window.id === "cell-0" ? "a" : "b" })),
    ...extra,
    { id: "watchlist", link: "b", kind: "watchlist" },
    NORMAL_ORDER,
  ]);
}

test("차트가 없는 한 벌에 일반주문 창이 있으면 미리 보기 없이 놓기를 거절하고 배치를 바꾸지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openSetWithNormalOrder(page, scenario, []);
  const frames = page.locator("[data-canvas-window]");
  await expect(frame(page, "normal_order")).toBeVisible();
  const before = await frames.count();
  await page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${OTHER}"]`).hover();
  await page.mouse.down();
  await moveOnto(page, cell(page));
  const zone = page.locator('[data-symbol-set-zone="left"]');
  await moveOnto(page, zone);
  const reason = "일반주문 창은 놓은 종목을 저장할 수 없습니다. 같은 그룹 차트를 꺼내거나 더한 뒤 다시 놓으세요";
  await expect(page.locator("[data-symbol-set-refusal]")).toHaveText(reason);
  await expect(page.locator("[data-symbol-set-refusal]")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("[data-symbol-set-preview]")).toHaveCount(0);
  await page.mouse.up();
  await expect(toasts(page).filter({ hasText: reason })).toHaveCount(1);
  await expect(page.locator("[data-symbol-set-refusal]")).toHaveCount(0);
  await expect(frames).toHaveCount(before);
  await expect(frame(page, "order").getByTestId("order-window")).toHaveAttribute("data-symbol", CODE);
});

test("같은 색 차트가 보이면 일반주문 창까지 한 벌 더해지고 다른 브라우저에서 열어도 놓은 종목으로 주문한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openSetWithNormalOrder(page, scenario, [{ id: "cell-1", link: "b", kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS }]);
  const added = frame(page, "normal_order-2");
  await addOtherSet(page);
  await expect(added).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.getByText(/저장함$/).first()).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await reloadChart(page);
  await added.getByTestId("normal-order-submit").click();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place").map(({ body }) => body.code)).toEqual([OTHER]);
});
