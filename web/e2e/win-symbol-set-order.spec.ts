import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { BASE, CODE, openOrderWindow, ordersOn, test, tradingApi, writesTo } from "./order-window";
import { cell, expect, pollSaved } from "./harness";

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
