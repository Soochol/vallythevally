import type { Locator, Page } from "@playwright/test";
import { expect, windowHeaderById } from "./harness";
import { openOrderWindow, ordersOn, test, tradingApi, CODE } from "./order-window";
import { grabPoint } from "./window-grab";

const quantity = (within: Locator) => within.getByRole("textbox", { name: "수량", exact: true });
const tag = (page: Page) => page.locator('[data-tucked-tag="order"]');
const peek = (page: Page) => page.locator("[data-tucked-peek]");

async function tuckOrder(page: Page, handle: { x: number; y: number }): Promise<void> {
  const room = (await page.getByRole("main", { name: "작업 영역" }).boundingBox())!;
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(room.x + room.width * 0.4, room.y + room.height - 4, { steps: 8 });
  await page.mouse.up();
  await expect(tag(page)).toBeVisible();
}

const MODES = [
  {
    name: "캔버스",
    rightEdgeWidth: 420,
    handle: (page: Page) => grabPoint(windowHeaderById(page, "order")),
  },
  {
    name: "도킹",
    rightEdgeWidth: null,
    handle: async (page: Page) => {
      const tab = page.locator("#window-tab-order");
      await page.locator(".dock-tabs", { has: tab }).hover();
      const box = (await tab.boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    },
  },
] as const;

for (const { name, rightEdgeWidth, handle } of MODES) {
  test(`${name}: 넣어 둔 호가주문창은 올렸다가 꺼내도 종목과 수량 초안이 그대로다`, async ({ page, scenario }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) => {
      if (rightEdgeWidth === null) scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
      return windows;
    }, false, rightEdgeWidth);
    const order = page.getByTestId("order-window");
    await expect(order.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
    await quantity(order).fill("37");
    await tuckOrder(page, await handle(page));
    await expect(order).toBeHidden();
    await page.mouse.move(2, 2);
    await tag(page).hover();
    await expect(peek(page).getByTestId("order-window")).toHaveAttribute("data-symbol", CODE);
    await expect(quantity(peek(page))).toHaveValue("37");
    await tag(page).click();
    await expect(tag(page)).toHaveCount(0);
    await expect(order).toHaveAttribute("data-symbol", CODE);
    await expect(quantity(order)).toHaveValue("37");
    expect(api.writes.filter((write) => write.path.startsWith("/api/trading/commands/"))).toEqual([]);
  });
}
